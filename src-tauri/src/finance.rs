use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

fn days_in_month(year: i32, month: u32) -> u32 {
    let next_month_first = if month == 12 {
        NaiveDate::from_ymd_opt(year + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1)
    }
    .expect("valid calendar date");
    let this_month_first = NaiveDate::from_ymd_opt(year, month, 1).expect("valid calendar date");
    (next_month_first - this_month_first).num_days() as u32
}

fn add_months(date: NaiveDate, months: i32) -> NaiveDate {
    let total_months = date.year() * 12 + (date.month() as i32 - 1) + months;
    let new_year = total_months.div_euclid(12);
    let new_month = (total_months.rem_euclid(12) + 1) as u32;
    let new_day = date.day().min(days_in_month(new_year, new_month));
    NaiveDate::from_ymd_opt(new_year, new_month, new_day).expect("valid calendar date")
}

/// Every calendar date in `[start, end]` (inclusive) that counts as a
/// collection day for `frequency`: every day for "daily"; the chosen weekday
/// (`collection_day` as 0=Monday..6=Sunday, defaulting to `start`'s own
/// weekday) for "weekly"; or the chosen day-of-month (`collection_day` as
/// 1-31, defaulting to `start`'s own day, clamped down at short months) for
/// "monthly". This drives the payment count directly from the account's
/// actual date range rather than from a manually chosen installment amount.
fn collection_dates_between(
    start: NaiveDate,
    end: NaiveDate,
    frequency: &str,
    collection_day: Option<i64>,
) -> Vec<NaiveDate> {
    if end < start {
        return Vec::new();
    }

    match frequency {
        "weekly" => {
            let target = collection_day
                .unwrap_or(start.weekday().num_days_from_monday() as i64)
                .clamp(0, 6);
            let start_weekday = start.weekday().num_days_from_monday() as i64;
            let offset = (target - start_weekday).rem_euclid(7);
            let mut date = start + Duration::days(offset);
            let mut dates = Vec::new();
            while date <= end {
                dates.push(date);
                date += Duration::weeks(1);
            }
            dates
        }
        "monthly" => {
            let target_day = collection_day.unwrap_or(start.day() as i64).clamp(1, 31) as u32;
            let month_anchor = NaiveDate::from_ymd_opt(start.year(), start.month(), 1)
                .expect("valid calendar date");
            let mut dates = Vec::new();
            let mut month_offset = 0i32;
            loop {
                let month_start = add_months(month_anchor, month_offset);
                let day = target_day.min(days_in_month(month_start.year(), month_start.month()));
                let candidate =
                    NaiveDate::from_ymd_opt(month_start.year(), month_start.month(), day)
                        .expect("valid calendar date");
                if candidate > end {
                    break;
                }
                if candidate >= start {
                    dates.push(candidate);
                }
                month_offset += 1;
            }
            dates
        }
        _ => {
            let mut dates = Vec::new();
            let mut date = start;
            while date <= end {
                dates.push(date);
                date += Duration::days(1);
            }
            dates
        }
    }
}

/// The [start, end] date range for "today", "this week" (Monday–Sunday), or
/// "this month" — used to summarize an account's collection for the current
/// period, recomputed live rather than accumulating one column per day the
/// way a spreadsheet would.
fn period_bounds(period: &str, today: NaiveDate) -> (NaiveDate, NaiveDate) {
    match period {
        "week" => {
            let days_from_monday = today.weekday().num_days_from_monday() as i64;
            let monday = today - Duration::days(days_from_monday);
            (monday, monday + Duration::days(6))
        }
        "month" => {
            let start = NaiveDate::from_ymd_opt(today.year(), today.month(), 1)
                .expect("valid calendar date");
            let last_day = days_in_month(today.year(), today.month());
            let end = NaiveDate::from_ymd_opt(today.year(), today.month(), last_day)
                .expect("valid calendar date");
            (start, end)
        }
        _ => (today, today),
    }
}

/// Maps a summary period to the `collection_frequency` it corresponds to —
/// the Daily tab is only meaningful for accounts collected daily, Weekly for
/// weekly accounts, and so on, so each tab filters to its matching accounts.
fn frequency_for_period(period: &str) -> &'static str {
    match period {
        "week" => "weekly",
        "month" => "monthly",
        _ => "daily",
    }
}

/// Inserts one `payment_schedule` row per date in `due_dates`, splitting
/// `remaining_amount` across them at `installment_amount` per row and sizing
/// the last row down to the exact remainder rather than overshooting.
///
/// `installment_amount` is usually the auto-computed even split, but a
/// user-chosen collection amount (e.g. a round ₹100/day) can under- or
/// overshoot what `due_dates` alone would imply: too small and the last date
/// would otherwise have to absorb a disproportionate lump, too large and a
/// naive even split would go negative before the last date. Tracking a
/// running balance and stopping as soon as it's paid off handles both —
/// every row before the last is `installment_amount` (or less, if that would
/// overshoot), and any dates left over once the balance hits zero are simply
/// not scheduled. Returns the last due date actually inserted, or `None` if
/// there's nothing to schedule.
async fn insert_schedule_rows_for_dates(
    tx: &mut sqlx::SqliteConnection,
    finance_account_id: i64,
    due_dates: &[NaiveDate],
    installment_amount: i64,
    remaining_amount: i64,
) -> Result<Option<NaiveDate>, sqlx::Error> {
    if remaining_amount <= 0 || due_dates.is_empty() {
        return Ok(None);
    }

    let count = due_dates.len() as i64;
    let mut remaining = remaining_amount;
    let mut last_inserted_date = None;

    for (i, due_date) in due_dates.iter().enumerate() {
        if remaining <= 0 {
            break;
        }

        let is_last_date = i as i64 == count - 1;
        let expected_amount = if is_last_date || installment_amount >= remaining {
            remaining
        } else {
            installment_amount
        };

        sqlx::query(
            "INSERT INTO payment_schedule (finance_account_id, due_date, expected_amount) VALUES (?, ?, ?)",
        )
        .bind(finance_account_id)
        .bind(due_date.format("%Y-%m-%d").to_string())
        .bind(expected_amount)
        .execute(&mut *tx)
        .await?;

        remaining -= expected_amount;
        last_inserted_date = Some(*due_date);
    }

    Ok(last_inserted_date)
}

#[derive(Serialize, sqlx::FromRow)]
pub struct FinanceAccount {
    pub id: i64,
    pub finance_code: String,
    pub customer_id: i64,
    pub principal_amount: i64,
    pub interest_amount: i64,
    pub collection_frequency: String,
    pub collection_day: Option<i64>,
    pub installment_amount: i64,
    pub start_date: String,
    pub expected_completion_date: Option<String>,
    pub status: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, sqlx::FromRow)]
/// Carries every term an account was created with — not just the ones the
/// table shows — so a CSV export can round-trip back through the import
/// wizard.
pub struct FinanceAccountListItem {
    pub id: i64,
    pub finance_code: String,
    pub customer_id: i64,
    pub customer_name: String,
    pub customer_code: String,
    pub collection_frequency: String,
    pub collection_day: Option<i64>,
    pub installment_amount: i64,
    pub payment_count: i64,
    pub start_date: String,
    pub expected_completion_date: Option<String>,
    pub notes: Option<String>,
    pub status: String,
    pub principal_amount: i64,
    pub total_payable: i64,
    pub interest_amount: i64,
    pub amount_collected: i64,
    pub outstanding_balance: i64,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct FinancePeriodRow {
    pub finance_account_id: i64,
    pub finance_code: String,
    pub customer_name: String,
    pub collection_frequency: String,
    pub installment_amount: i64,
    pub payment_count: i64,
    pub status: String,
    pub total_payable: i64,
    pub interest_amount: i64,
    pub outstanding_balance: i64,
    pub period_collected: i64,
}

/// `expected_completion_date` and (for weekly/monthly) `collection_day` are
/// required: the payment count is derived from the calendar span between
/// `start_date` and `expected_completion_date`. `collection_amount`, when
/// given, overrides the auto-computed even split with a round figure the
/// collector and customer agreed on (e.g. ₹100/day) — `insert_schedule_rows_for_dates`
/// reconciles it against the date range rather than requiring the two to
/// divide evenly.
#[derive(Deserialize)]
pub struct FinanceAccountInput {
    pub customer_id: i64,
    pub principal_amount: i64,
    pub interest_amount: i64,
    pub collection_frequency: String,
    pub collection_day: Option<i64>,
    pub collection_amount: Option<i64>,
    pub start_date: String,
    pub expected_completion_date: String,
    pub notes: Option<String>,
}

async fn list_finance_accounts_impl(
    pool: &SqlitePool,
    customer_id: Option<i64>,
) -> Result<Vec<FinanceAccountListItem>, sqlx::Error> {
    sqlx::query_as::<_, FinanceAccountListItem>(
        "SELECT
            fa.id,
            fa.finance_code,
            fa.customer_id,
            c.name AS customer_name,
            c.customer_code,
            fa.collection_frequency,
            fa.collection_day,
            fa.installment_amount,
            (SELECT COUNT(*) FROM payment_schedule ps WHERE ps.finance_account_id = fa.id) AS payment_count,
            fa.start_date,
            fa.expected_completion_date,
            fa.notes,
            fa.status,
            fa.principal_amount,
            fab.total_payable,
            fa.interest_amount,
            fab.amount_collected,
            fab.outstanding_balance
         FROM finance_accounts fa
         JOIN customers c ON c.id = fa.customer_id
         JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         WHERE ?1 IS NULL OR fa.customer_id = ?1
         ORDER BY fa.created_at DESC",
    )
    .bind(customer_id)
    .fetch_all(pool)
    .await
}

async fn get_finance_period_summary_impl(
    pool: &SqlitePool,
    period: &str,
    today: NaiveDate,
) -> Result<Vec<FinancePeriodRow>, sqlx::Error> {
    let (start, end) = period_bounds(period, today);
    let frequency = frequency_for_period(period);

    sqlx::query_as::<_, FinancePeriodRow>(
        "SELECT
            fa.id AS finance_account_id,
            fa.finance_code,
            c.name AS customer_name,
            fa.collection_frequency,
            fa.installment_amount,
            (SELECT COUNT(*) FROM payment_schedule ps WHERE ps.finance_account_id = fa.id) AS payment_count,
            fa.status,
            fab.total_payable,
            fa.interest_amount,
            fab.outstanding_balance,
            CAST(COALESCE(SUM(
                CASE WHEN p.payment_date >= ?1 AND p.payment_date <= ?2 THEN p.amount ELSE 0 END
            ), 0) AS INTEGER) AS period_collected
         FROM finance_accounts fa
         JOIN customers c ON c.id = fa.customer_id
         JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         LEFT JOIN payments p ON p.finance_account_id = fa.id
         WHERE fa.collection_frequency = ?3
         GROUP BY fa.id
         ORDER BY c.name",
    )
    .bind(start.format("%Y-%m-%d").to_string())
    .bind(end.format("%Y-%m-%d").to_string())
    .bind(frequency)
    .fetch_all(pool)
    .await
}

async fn get_finance_account_summary_impl(
    pool: &SqlitePool,
    id: i64,
) -> Result<FinanceAccountListItem, sqlx::Error> {
    sqlx::query_as::<_, FinanceAccountListItem>(
        "SELECT
            fa.id,
            fa.finance_code,
            fa.customer_id,
            c.name AS customer_name,
            c.customer_code,
            fa.collection_frequency,
            fa.collection_day,
            fa.installment_amount,
            (SELECT COUNT(*) FROM payment_schedule ps WHERE ps.finance_account_id = fa.id) AS payment_count,
            fa.start_date,
            fa.expected_completion_date,
            fa.notes,
            fa.status,
            fa.principal_amount,
            fab.total_payable,
            fa.interest_amount,
            fab.amount_collected,
            fab.outstanding_balance
         FROM finance_accounts fa
         JOIN customers c ON c.id = fa.customer_id
         JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         WHERE fa.id = ?",
    )
    .bind(id)
    .fetch_one(pool)
    .await
}

async fn get_finance_account_impl(pool: &SqlitePool, id: i64) -> Result<FinanceAccount, sqlx::Error> {
    sqlx::query_as::<_, FinanceAccount>("SELECT * FROM finance_accounts WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
}

/// Frequencies where the collector picks a specific day (weekday for weekly,
/// day-of-month for monthly) rather than every day counting automatically.
fn frequency_requires_collection_day(frequency: &str) -> bool {
    matches!(frequency, "weekly" | "monthly")
}

async fn create_finance_account_impl(
    pool: &SqlitePool,
    input: &FinanceAccountInput,
) -> Result<FinanceAccount, sqlx::Error> {
    let start = NaiveDate::parse_from_str(&input.start_date, "%Y-%m-%d")
        .map_err(|e| sqlx::Error::Protocol(format!("invalid start_date: {e}")))?;
    let expected_completion =
        NaiveDate::parse_from_str(&input.expected_completion_date, "%Y-%m-%d")
            .map_err(|e| sqlx::Error::Protocol(format!("invalid expected_completion_date: {e}")))?;

    if expected_completion < start {
        return Err(sqlx::Error::Protocol(
            "expected completion date must be on or after the start date".to_string(),
        ));
    }

    if frequency_requires_collection_day(&input.collection_frequency) && input.collection_day.is_none()
    {
        return Err(sqlx::Error::Protocol(
            "collection day is required for weekly and monthly accounts".to_string(),
        ));
    }

    let due_dates = collection_dates_between(
        start,
        expected_completion,
        &input.collection_frequency,
        input.collection_day,
    );
    if due_dates.is_empty() {
        return Err(sqlx::Error::Protocol(
            "no valid payment dates fall between the start date and expected completion date"
                .to_string(),
        ));
    }

    // Interest is collected upfront at issuance, outside the payment
    // schedule, so the schedule and installment sizing are principal only.
    let total_payable = input.principal_amount;
    let count = due_dates.len() as i64;
    let installment_amount = match input.collection_amount {
        Some(amount) if amount > 0 => amount,
        _ => ((total_payable + count - 1) / count).max(1),
    };

    let mut tx = pool.begin().await?;

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO finance_accounts (
            finance_code, customer_id, principal_amount, interest_amount,
            collection_frequency, collection_day, installment_amount,
            start_date, expected_completion_date, notes
         ) VALUES ('', ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(input.customer_id)
    .bind(input.principal_amount)
    .bind(input.interest_amount)
    .bind(&input.collection_frequency)
    .bind(input.collection_day)
    .bind(installment_amount)
    .bind(&input.start_date)
    .bind(&input.expected_completion_date)
    .bind(&input.notes)
    .fetch_one(&mut *tx)
    .await?;

    let finance_code = format!("FIN-{id:05}");
    sqlx::query("UPDATE finance_accounts SET finance_code = ? WHERE id = ?")
        .bind(&finance_code)
        .bind(id)
        .execute(&mut *tx)
        .await?;

    insert_schedule_rows_for_dates(&mut tx, id, &due_dates, installment_amount, total_payable)
        .await?;

    tx.commit().await?;

    get_finance_account_impl(pool, id).await
}

/// Editing a finance account's terms (principal, interest, installment,
/// frequency, start date) can invalidate the payment schedule generated at
/// creation time. Rather than leaving stale due dates around, this discards
/// only the schedule rows nothing has been collected against yet — anything
/// with a payment linked to it is left untouched for history — and reflows
/// the remaining balance (new total payable minus what's actually been
/// collected, the source of truth) into a fresh schedule under the new
/// terms, continuing from the last preserved due date.
async fn update_finance_account_impl(
    pool: &SqlitePool,
    id: i64,
    input: &FinanceAccountInput,
) -> Result<FinanceAccount, sqlx::Error> {
    let expected_completion =
        NaiveDate::parse_from_str(&input.expected_completion_date, "%Y-%m-%d")
            .map_err(|e| sqlx::Error::Protocol(format!("invalid expected_completion_date: {e}")))?;

    if frequency_requires_collection_day(&input.collection_frequency) && input.collection_day.is_none()
    {
        return Err(sqlx::Error::Protocol(
            "collection day is required for weekly and monthly accounts".to_string(),
        ));
    }

    let mut tx = pool.begin().await?;

    sqlx::query(
        "UPDATE finance_accounts SET
            customer_id = ?, principal_amount = ?, interest_amount = ?,
            collection_frequency = ?, collection_day = ?, start_date = ?,
            expected_completion_date = ?, notes = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?",
    )
    .bind(input.customer_id)
    .bind(input.principal_amount)
    .bind(input.interest_amount)
    .bind(&input.collection_frequency)
    .bind(input.collection_day)
    .bind(&input.start_date)
    .bind(&input.expected_completion_date)
    .bind(&input.notes)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "DELETE FROM payment_schedule
         WHERE finance_account_id = ?
           AND id NOT IN (
               SELECT DISTINCT payment_schedule_id FROM payments
               WHERE payment_schedule_id IS NOT NULL
           )",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;

    let last_preserved_date: Option<String> =
        sqlx::query_scalar("SELECT MAX(due_date) FROM payment_schedule WHERE finance_account_id = ?")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;

    let outstanding: i64 = sqlx::query_scalar(
        "SELECT outstanding_balance FROM finance_account_balances WHERE finance_account_id = ?",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;

    if outstanding > 0 {
        let next_start = match &last_preserved_date {
            Some(date_str) => {
                let date = NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
                    .map_err(|e| sqlx::Error::Protocol(format!("invalid stored due_date: {e}")))?;
                date + Duration::days(1)
            }
            None => NaiveDate::parse_from_str(&input.start_date, "%Y-%m-%d")
                .map_err(|e| sqlx::Error::Protocol(format!("invalid start_date: {e}")))?,
        };

        let due_dates = collection_dates_between(
            next_start,
            expected_completion,
            &input.collection_frequency,
            input.collection_day,
        );
        if due_dates.is_empty() {
            return Err(sqlx::Error::Protocol(
                "no valid payment dates fall between the remaining schedule and the expected completion date"
                    .to_string(),
            ));
        }

        let count = due_dates.len() as i64;
        let installment_amount = match input.collection_amount {
            Some(amount) if amount > 0 => amount,
            _ => ((outstanding + count - 1) / count).max(1),
        };

        sqlx::query("UPDATE finance_accounts SET installment_amount = ? WHERE id = ?")
            .bind(installment_amount)
            .bind(id)
            .execute(&mut *tx)
            .await?;

        insert_schedule_rows_for_dates(&mut tx, id, &due_dates, installment_amount, outstanding)
            .await?;
    }

    crate::payments::sync_finance_status_with_balance(&mut tx, id).await?;

    tx.commit().await?;

    get_finance_account_impl(pool, id).await
}

#[derive(sqlx::FromRow)]
struct BackfillRow {
    id: i64,
    customer_id: i64,
    principal_amount: i64,
    interest_amount: i64,
    collection_frequency: String,
    collection_day: Option<i64>,
    start_date: String,
    expected_completion_date: Option<String>,
    notes: Option<String>,
}

const INTEREST_BACKFILL_FLAG: &str = "interest_excluded_schedule_backfill_done";

/// One-time startup backfill for accounts created before interest was
/// excluded from the payment schedule: reflows every account's unpaid
/// schedule rows through the same "preserve paid rows, regenerate the rest"
/// path `update_finance_account_impl` already uses for an edit, now that the
/// `finance_account_balances` view sizes `outstanding` off principal only.
/// Guarded by a `settings` flag so it only ever runs once — re-running it on
/// every launch would needlessly rewrite `updated_at` on every account.
/// Closed accounts are skipped: their balance is a deliberate write-off, not
/// something to resume collecting against.
pub(crate) async fn maybe_backfill_interest_excluded_schedules(pool: &SqlitePool) {
    let already_done: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
            .bind(INTEREST_BACKFILL_FLAG)
            .fetch_optional(pool)
            .await
            .unwrap_or(None);
    if already_done.is_some() {
        return;
    }

    let accounts: Vec<BackfillRow> = sqlx::query_as(
        "SELECT id, customer_id, principal_amount, interest_amount, collection_frequency,
                collection_day, start_date, expected_completion_date, notes
         FROM finance_accounts
         WHERE status != 'closed'",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for row in accounts {
        let Some(expected_completion_date) = row.expected_completion_date else {
            continue;
        };
        let input = FinanceAccountInput {
            customer_id: row.customer_id,
            principal_amount: row.principal_amount,
            interest_amount: row.interest_amount,
            collection_frequency: row.collection_frequency,
            collection_day: row.collection_day,
            collection_amount: None,
            start_date: row.start_date,
            expected_completion_date,
            notes: row.notes,
        };
        let _ = update_finance_account_impl(pool, row.id, &input).await;
    }

    let _ = sqlx::query(
        "INSERT INTO settings (key, value) VALUES (?, '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(INTEREST_BACKFILL_FLAG)
    .execute(pool)
    .await;
}

async fn set_finance_status_impl(
    pool: &SqlitePool,
    id: i64,
    status: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE finance_accounts SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    )
    .bind(status)
    .bind(id)
    .execute(pool)
    .await?;

    Ok(())
}

#[tauri::command]
pub async fn list_finance_accounts(
    db: tauri::State<'_, crate::db::Db>,
    customer_id: Option<i64>,
) -> Result<Vec<FinanceAccountListItem>, String> {
    list_finance_accounts_impl(&db.get(), customer_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_finance_period_summary(
    db: tauri::State<'_, crate::db::Db>,
    period: String,
    date: String,
) -> Result<Vec<FinancePeriodRow>, String> {
    let today = NaiveDate::parse_from_str(&date, "%Y-%m-%d").map_err(|e| e.to_string())?;
    get_finance_period_summary_impl(&db.get(), &period, today)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_finance_account_summary(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<FinanceAccountListItem, String> {
    get_finance_account_summary_impl(&db.get(), id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_finance_account(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<FinanceAccount, String> {
    get_finance_account_impl(&db.get(), id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_finance_account(
    db: tauri::State<'_, crate::db::Db>,
    input: FinanceAccountInput,
) -> Result<FinanceAccount, String> {
    create_finance_account_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_finance_account(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
    input: FinanceAccountInput,
) -> Result<FinanceAccount, String> {
    update_finance_account_impl(&db.get(), id, &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_finance_status(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
    status: String,
) -> Result<(), String> {
    set_finance_status_impl(&db.get(), id, &status)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
pub mod tests_support {
    use super::*;

    /// Reproduces the pre-count-based-scheduling test fixtures: computes an
    /// `expected_completion_date` that yields the same number of installments
    /// (`ceil(total / installment_amount)`) the old amount-driven scheduling
    /// would have produced, so existing test expectations keep holding.
    pub async fn create_test_finance_account(
        pool: &SqlitePool,
        customer_id: i64,
        principal_amount: i64,
        interest_amount: i64,
        collection_frequency: &str,
        installment_amount: i64,
        start_date: &str,
    ) -> FinanceAccount {
        // Interest is excluded from the schedule, so the count driving
        // `expected_completion_date` is derived from principal alone.
        let count = ((principal_amount + installment_amount - 1) / installment_amount).max(1);
        let start = NaiveDate::parse_from_str(start_date, "%Y-%m-%d").unwrap();
        let last_date = match collection_frequency {
            "weekly" => start + Duration::weeks(count - 1),
            "monthly" => add_months(start, (count - 1) as i32),
            _ => start + Duration::days(count - 1),
        };

        let input = FinanceAccountInput {
            customer_id,
            principal_amount,
            interest_amount,
            collection_frequency: collection_frequency.to_string(),
            collection_day: None,
            collection_amount: None,
            start_date: start_date.to_string(),
            expected_completion_date: last_date.format("%Y-%m-%d").to_string(),
            notes: None,
        };
        create_finance_account_impl(pool, &input).await.unwrap()
    }

    /// Full control over `collection_day` and `expected_completion_date`, for
    /// tests that need to exercise weekly/monthly accounts whose collection
    /// day doesn't just default to the start date's own weekday/day-of-month.
    #[allow(clippy::too_many_arguments)]
    pub async fn create_test_finance_account_with_schedule(
        pool: &SqlitePool,
        customer_id: i64,
        principal_amount: i64,
        interest_amount: i64,
        collection_frequency: &str,
        collection_day: Option<i64>,
        start_date: &str,
        expected_completion_date: &str,
    ) -> FinanceAccount {
        let input = FinanceAccountInput {
            customer_id,
            principal_amount,
            interest_amount,
            collection_frequency: collection_frequency.to_string(),
            collection_day,
            collection_amount: None,
            start_date: start_date.to_string(),
            expected_completion_date: expected_completion_date.to_string(),
            notes: None,
        };
        create_finance_account_impl(pool, &input).await.unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::customers::tests_support::create_test_customer;

    async fn setup() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    fn sample_input(customer_id: i64) -> FinanceAccountInput {
        FinanceAccountInput {
            customer_id,
            principal_amount: 1_000_000,
            interest_amount: 100_000,
            collection_frequency: "daily".to_string(),
            collection_day: None,
            collection_amount: None,
            start_date: "2026-08-05".to_string(),
            // 10 daily payments, matching the account's own start date.
            expected_completion_date: "2026-08-14".to_string(),
            notes: None,
        }
    }

    #[tokio::test]
    async fn create_list_update_round_trip() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;

        let created = create_finance_account_impl(&pool, &sample_input(customer_id))
            .await
            .unwrap();
        assert_eq!(created.finance_code, "FIN-00001");
        assert_eq!(created.status, "active");
        // principal 1,000,000 (interest excluded) over 10 daily payments
        // divides evenly.
        assert_eq!(created.installment_amount, 100_000);

        let list = list_finance_accounts_impl(&pool, None).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].total_payable, 1_000_000);
        assert_eq!(list[0].interest_amount, 100_000);
        assert_eq!(list[0].outstanding_balance, 1_000_000);
        assert_eq!(list[0].customer_name, "Faisal");
        assert_eq!(list[0].payment_count, 10);

        let summary = get_finance_account_summary_impl(&pool, created.id)
            .await
            .unwrap();
        assert_eq!(summary.finance_code, "FIN-00001");
        assert_eq!(summary.customer_name, "Faisal");
        assert_eq!(summary.total_payable, 1_000_000);
        assert_eq!(summary.payment_count, 10);

        // Doubling the payment window (nothing collected yet, so the whole
        // schedule regenerates) should halve the derived installment amount.
        let mut updated_input = sample_input(customer_id);
        updated_input.expected_completion_date = "2026-08-24".to_string();
        let updated = update_finance_account_impl(&pool, created.id, &updated_input)
            .await
            .unwrap();
        assert_eq!(updated.installment_amount, 50_000);

        set_finance_status_impl(&pool, created.id, "completed")
            .await
            .unwrap();
        let fetched = get_finance_account_impl(&pool, created.id).await.unwrap();
        assert_eq!(fetched.status, "completed");
    }

    #[tokio::test]
    async fn schedule_generation_sizes_last_installment_to_the_remainder() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Rathika").await;

        let mut input = sample_input(customer_id);
        input.principal_amount = 1_050;
        input.interest_amount = 0;
        // 11 daily payments (2026-08-05 through 2026-08-15 inclusive).
        input.expected_completion_date = "2026-08-15".to_string();
        let account = create_finance_account_impl(&pool, &input).await.unwrap();

        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT due_date, expected_amount FROM payment_schedule WHERE finance_account_id = ? ORDER BY id",
        )
        .bind(account.id)
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(rows.len(), 11);
        let sum: i64 = rows.iter().map(|(_, amount)| amount).sum();
        assert_eq!(sum, 1_050);
        // ceil(1050 / 11) = 96 per installment, with the last row absorbing
        // the remainder rather than overshooting the total.
        assert_eq!(account.installment_amount, 96);
        assert_eq!(rows[9].1, 96);
        assert_eq!(rows[10].1, 90); // last installment is the remainder
        assert_eq!(rows[0].0, "2026-08-05");
        assert_eq!(rows[10].0, "2026-08-15");
        assert_eq!(account.expected_completion_date, Some("2026-08-15".to_string()));
    }

    #[tokio::test]
    async fn custom_collection_amount_too_small_for_the_window_loads_the_last_installment() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;

        // 1,000 principal over 5 daily dates would auto-compute to 200/day,
        // but the customer/collector agreed on a round 100/day instead —
        // too little to clear the balance across just 5 dates.
        let mut input = sample_input(customer_id);
        input.principal_amount = 1_000;
        input.interest_amount = 0;
        input.collection_amount = Some(100);
        input.start_date = "2026-08-01".to_string();
        input.expected_completion_date = "2026-08-05".to_string();
        let account = create_finance_account_impl(&pool, &input).await.unwrap();

        assert_eq!(account.installment_amount, 100);

        let rows: Vec<i64> = sqlx::query_scalar(
            "SELECT expected_amount FROM payment_schedule WHERE finance_account_id = ? ORDER BY due_date",
        )
        .bind(account.id)
        .fetch_all(&pool)
        .await
        .unwrap();
        // First 4 dates at the chosen 100/day, the 5th (last) absorbs the
        // remaining 600 rather than extending past the picked end date.
        assert_eq!(rows, vec![100, 100, 100, 100, 600]);
    }

    #[tokio::test]
    async fn custom_collection_amount_too_large_for_the_window_finishes_early() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Rathika").await;

        // 500 principal over 10 daily dates at a chosen 100/day pays off in
        // 5 — the remaining 5 dates should simply never get a row rather
        // than the schedule going negative trying to fill every date.
        let mut input = sample_input(customer_id);
        input.principal_amount = 500;
        input.interest_amount = 0;
        input.collection_amount = Some(100);
        input.start_date = "2026-08-01".to_string();
        input.expected_completion_date = "2026-08-10".to_string();
        let account = create_finance_account_impl(&pool, &input).await.unwrap();

        assert_eq!(account.installment_amount, 100);

        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT due_date, expected_amount FROM payment_schedule WHERE finance_account_id = ? ORDER BY due_date",
        )
        .bind(account.id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            rows,
            vec![
                ("2026-08-01".to_string(), 100),
                ("2026-08-02".to_string(), 100),
                ("2026-08-03".to_string(), 100),
                ("2026-08-04".to_string(), 100),
                ("2026-08-05".to_string(), 100),
            ]
        );
    }

    #[tokio::test]
    async fn monthly_schedule_clamps_day_at_month_end() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Jayalakshmi").await;

        let mut input = sample_input(customer_id);
        input.collection_frequency = "monthly".to_string();
        input.collection_day = Some(31);
        input.principal_amount = 300;
        input.interest_amount = 0;
        input.start_date = "2026-01-31".to_string();
        input.expected_completion_date = "2026-03-31".to_string();
        let account = create_finance_account_impl(&pool, &input).await.unwrap();

        let due_dates: Vec<String> = sqlx::query_scalar(
            "SELECT due_date FROM payment_schedule WHERE finance_account_id = ? ORDER BY id",
        )
        .bind(account.id)
        .fetch_all(&pool)
        .await
        .unwrap();

        // Each installment anchors to the original day-of-month (31), only
        // clamping down for short months — 2026 is not a leap year, so Feb
        // clamps to 28, but March has 31 days and is unaffected.
        assert_eq!(due_dates, vec!["2026-01-31", "2026-02-28", "2026-03-31"]);
    }

    async fn due_dates_for(pool: &SqlitePool, finance_account_id: i64) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT due_date FROM payment_schedule WHERE finance_account_id = ? ORDER BY due_date",
        )
        .bind(finance_account_id)
        .fetch_all(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn editing_before_any_payment_fully_regenerates_schedule() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;

        let mut input = sample_input(customer_id);
        input.principal_amount = 1_000;
        input.interest_amount = 0;
        input.start_date = "2026-08-01".to_string();
        input.expected_completion_date = "2026-08-10".to_string(); // 10 days
        let created = create_finance_account_impl(&pool, &input).await.unwrap();
        assert_eq!(due_dates_for(&pool, created.id).await.len(), 10);

        // Shrink the payment window before anything is collected: the old
        // 10-row schedule should be thrown away entirely for a new one.
        let mut edited_input = input;
        edited_input.expected_completion_date = "2026-08-05".to_string(); // 5 days
        let updated = update_finance_account_impl(&pool, created.id, &edited_input)
            .await
            .unwrap();

        let dates = due_dates_for(&pool, created.id).await;
        assert_eq!(dates.len(), 5);
        assert_eq!(dates[0], "2026-08-01");
        assert_eq!(updated.installment_amount, 200); // ceil(1000 / 5)
        assert_eq!(updated.expected_completion_date, Some("2026-08-05".to_string()));
    }

    #[tokio::test]
    async fn editing_after_partial_collection_preserves_paid_rows_and_reflows_rest() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Rathika").await;

        let mut input = sample_input(customer_id);
        input.principal_amount = 1_000;
        input.interest_amount = 0;
        input.start_date = "2026-08-01".to_string();
        input.expected_completion_date = "2026-08-10".to_string(); // 10 days
        let created = create_finance_account_impl(&pool, &input).await.unwrap();

        let schedule_rows: Vec<(i64, String)> = sqlx::query_as(
            "SELECT id, due_date FROM payment_schedule WHERE finance_account_id = ? ORDER BY due_date",
        )
        .bind(created.id)
        .fetch_all(&pool)
        .await
        .unwrap();

        // Pay off the first two installments (2026-08-01 and 2026-08-02).
        for (schedule_id, due_date) in &schedule_rows[0..2] {
            crate::payments::create_payment_impl(
                &pool,
                &crate::payments::PaymentInput {
                    finance_account_id: created.id,
                    payment_schedule_id: Some(*schedule_id),
                    amount: 100,
                    payment_type: "full".to_string(),
                    payment_mode: "cash".to_string(),
                    payment_date: due_date.clone(),
                    notes: None,
                },
            )
            .await
            .unwrap();
        }

        // Shrink the payment window for the remaining balance to just two
        // more days.
        let mut edited_input = input;
        edited_input.expected_completion_date = "2026-08-04".to_string();
        update_finance_account_impl(&pool, created.id, &edited_input)
            .await
            .unwrap();

        let dates = due_dates_for(&pool, created.id).await;
        // The two paid dates survive untouched, plus new rows for the
        // remaining 800 at 400/installment (2 more), continuing from the
        // day after the last preserved due date (2026-08-02 -> 2026-08-03).
        assert_eq!(dates, vec!["2026-08-01", "2026-08-02", "2026-08-03", "2026-08-04"]);

        let amounts: Vec<i64> = sqlx::query_scalar(
            "SELECT expected_amount FROM payment_schedule WHERE finance_account_id = ? ORDER BY due_date",
        )
        .bind(created.id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(amounts, vec![100, 100, 400, 400]);
    }

    #[tokio::test]
    async fn editing_to_a_lower_total_than_collected_completes_the_account() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Jayalakshmi").await;

        let mut input = sample_input(customer_id);
        input.principal_amount = 1_000;
        input.interest_amount = 0;
        input.start_date = "2026-08-01".to_string();
        input.expected_completion_date = "2026-08-10".to_string(); // 10 days
        let created = create_finance_account_impl(&pool, &input).await.unwrap();

        let first_schedule_id: i64 = sqlx::query_scalar(
            "SELECT id FROM payment_schedule WHERE finance_account_id = ? ORDER BY due_date LIMIT 1",
        )
        .bind(created.id)
        .fetch_one(&pool)
        .await
        .unwrap();

        crate::payments::create_payment_impl(
            &pool,
            &crate::payments::PaymentInput {
                finance_account_id: created.id,
                payment_schedule_id: Some(first_schedule_id),
                amount: 500,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-01".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        // Lower the principal to exactly what's already been collected.
        let mut edited_input = input;
        edited_input.principal_amount = 500;
        let updated = update_finance_account_impl(&pool, created.id, &edited_input)
            .await
            .unwrap();

        assert_eq!(updated.status, "completed");
        let dates = due_dates_for(&pool, created.id).await;
        assert_eq!(dates, vec!["2026-08-01"]);
    }

    #[test]
    fn period_bounds_computes_correct_week_and_month_windows() {
        // 2026-08-06 is a Thursday.
        let thursday = NaiveDate::from_ymd_opt(2026, 8, 6).unwrap();

        assert_eq!(period_bounds("day", thursday), (thursday, thursday));

        let (week_start, week_end) = period_bounds("week", thursday);
        assert_eq!(week_start, NaiveDate::from_ymd_opt(2026, 8, 3).unwrap()); // Monday
        assert_eq!(week_end, NaiveDate::from_ymd_opt(2026, 8, 9).unwrap()); // Sunday

        let (month_start, month_end) = period_bounds("month", thursday);
        assert_eq!(month_start, NaiveDate::from_ymd_opt(2026, 8, 1).unwrap());
        assert_eq!(month_end, NaiveDate::from_ymd_opt(2026, 8, 31).unwrap());

        // A Monday should be its own week start.
        let monday = NaiveDate::from_ymd_opt(2026, 8, 3).unwrap();
        assert_eq!(period_bounds("week", monday).0, monday);
    }

    #[tokio::test]
    async fn period_summary_filters_by_matching_frequency_and_sums_within_the_window() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Sarbudeen").await;

        // Daily-frequency account, with payments spread across last month,
        // earlier this month, and this week.
        let mut daily_input = sample_input(customer_id);
        daily_input.principal_amount = 10_000;
        daily_input.interest_amount = 0;
        daily_input.start_date = "2026-07-01".to_string();
        daily_input.expected_completion_date = "2026-12-31".to_string();
        let daily_account = create_finance_account_impl(&pool, &daily_input)
            .await
            .unwrap();
        for (date, amount) in [
            ("2026-07-15", 500), // outside this month entirely
            ("2026-08-01", 100), // this month, but not this week
            ("2026-08-04", 100), // this week (Tue)
            ("2026-08-06", 100), // this week (Thu) — same as "today" below
        ] {
            crate::payments::create_payment_impl(
                &pool,
                &crate::payments::PaymentInput {
                    finance_account_id: daily_account.id,
                    payment_schedule_id: None,
                    amount,
                    payment_type: "full".to_string(),
                    payment_mode: "cash".to_string(),
                    payment_date: date.to_string(),
                    notes: None,
                },
            )
            .await
            .unwrap();
        }

        // Weekly-frequency account, paid once this week.
        let mut weekly_input = sample_input(customer_id);
        weekly_input.collection_frequency = "weekly".to_string();
        weekly_input.collection_day = Some(1); // Tuesday, matching start_date
        weekly_input.principal_amount = 5_000;
        weekly_input.interest_amount = 0;
        weekly_input.start_date = "2026-08-04".to_string();
        weekly_input.expected_completion_date = "2026-12-31".to_string();
        let weekly_account = create_finance_account_impl(&pool, &weekly_input)
            .await
            .unwrap();
        crate::payments::create_payment_impl(
            &pool,
            &crate::payments::PaymentInput {
                finance_account_id: weekly_account.id,
                payment_schedule_id: None,
                amount: 500,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-04".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        // Monthly-frequency account, paid once this month.
        let mut monthly_input = sample_input(customer_id);
        monthly_input.collection_frequency = "monthly".to_string();
        monthly_input.collection_day = Some(1);
        monthly_input.principal_amount = 6_000;
        monthly_input.interest_amount = 0;
        monthly_input.start_date = "2026-08-01".to_string();
        monthly_input.expected_completion_date = "2026-12-31".to_string();
        let monthly_account = create_finance_account_impl(&pool, &monthly_input)
            .await
            .unwrap();
        crate::payments::create_payment_impl(
            &pool,
            &crate::payments::PaymentInput {
                finance_account_id: monthly_account.id,
                payment_schedule_id: None,
                amount: 2_000,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-02".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        let today = NaiveDate::from_ymd_opt(2026, 8, 6).unwrap(); // Thursday

        let daily = get_finance_period_summary_impl(&pool, "day", today)
            .await
            .unwrap();
        assert_eq!(daily.len(), 1);
        assert_eq!(daily[0].finance_account_id, daily_account.id);
        assert_eq!(daily[0].period_collected, 100);
        // Outstanding always reflects the full ledger, not just the period.
        assert_eq!(daily[0].outstanding_balance, 10_000 - 800);

        let weekly = get_finance_period_summary_impl(&pool, "week", today)
            .await
            .unwrap();
        assert_eq!(weekly.len(), 1);
        assert_eq!(weekly[0].finance_account_id, weekly_account.id);
        assert_eq!(weekly[0].period_collected, 500);

        let monthly = get_finance_period_summary_impl(&pool, "month", today)
            .await
            .unwrap();
        assert_eq!(monthly.len(), 1);
        assert_eq!(monthly[0].finance_account_id, monthly_account.id);
        assert_eq!(monthly[0].period_collected, 2_000);
    }
}
