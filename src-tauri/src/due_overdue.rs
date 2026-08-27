use serde::Serialize;
use sqlx::SqlitePool;

use crate::collection::get_todays_collection_impl;

#[derive(Serialize, Clone, sqlx::FromRow)]
pub struct MissedAccount {
    pub finance_account_id: i64,
    pub finance_code: String,
    pub customer_id: i64,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub oldest_due_date: String,
    pub missed_amount: i64,
    pub missed_count: i64,
    pub days_overdue: i64,
    pub oldest_schedule_id: i64,
    pub oldest_row_outstanding: i64,
    pub outstanding_balance: i64,
    pub installment_amount: i64,
}

#[derive(Serialize)]
pub struct DueOverdueSummary {
    pub date: String,
    /// KPIs below are installment counts, not rupee amounts — how much was
    /// (or wasn't) collected doesn't matter, only whether a collection was
    /// made on the day it was due. Per-account rupee shortfalls are still
    /// available on `accounts`.
    pub due_today_count: i64,
    pub pending_today_count: i64,
    pub overdue_1_3_count: i64,
    pub overdue_4_7_count: i64,
    pub overdue_8_plus_count: i64,
    pub total_overdue_count: i64,
    pub accounts: Vec<MissedAccount>,
}

pub(crate) async fn get_due_overdue_impl(
    pool: &SqlitePool,
    date: &str,
) -> Result<DueOverdueSummary, sqlx::Error> {
    let today = get_todays_collection_impl(pool, date).await?;

    let accounts = sqlx::query_as::<_, MissedAccount>(
        "WITH missed AS (
            SELECT
                ps.id AS schedule_id,
                ps.finance_account_id,
                ps.due_date,
                ps.expected_amount,
                CAST(COALESCE(SUM(p.amount), 0) AS INTEGER) AS collected_amount
            FROM payment_schedule ps
            LEFT JOIN payments p ON p.payment_schedule_id = ps.id
            WHERE ps.due_date < ?1
            GROUP BY ps.id
            -- A day counts as missed only when nothing was collected
            -- against it at all — a partial collection still clears it from
            -- the overdue backlog, even though the shortfall still shows up
            -- in the account's overall outstanding balance.
            HAVING collected_amount <= 0
         ),
         ranked AS (
            SELECT
                *,
                ROW_NUMBER() OVER (PARTITION BY finance_account_id ORDER BY due_date ASC) AS rn
            FROM missed
         ),
         per_account AS (
            SELECT
                finance_account_id,
                MIN(due_date) AS oldest_due_date,
                SUM(expected_amount - collected_amount) AS missed_amount,
                COUNT(*) AS missed_count
            FROM missed
            GROUP BY finance_account_id
         )
         SELECT
            pa.finance_account_id,
            fa.finance_code,
            c.id AS customer_id,
            c.name AS customer_name,
            c.phone AS customer_phone,
            pa.oldest_due_date,
            pa.missed_amount,
            pa.missed_count,
            CAST(julianday(?1) - julianday(pa.oldest_due_date) AS INTEGER) AS days_overdue,
            r.schedule_id AS oldest_schedule_id,
            (r.expected_amount - r.collected_amount) AS oldest_row_outstanding,
            fab.outstanding_balance,
            fa.installment_amount
         FROM per_account pa
         JOIN ranked r ON r.finance_account_id = pa.finance_account_id AND r.rn = 1
         JOIN finance_accounts fa ON fa.id = pa.finance_account_id
         JOIN customers c ON c.id = fa.customer_id
         JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         ORDER BY days_overdue DESC",
    )
    .bind(date)
    .fetch_all(pool)
    .await?;

    let mut overdue_1_3_count = 0;
    let mut overdue_4_7_count = 0;
    let mut overdue_8_plus_count = 0;

    for account in &accounts {
        match account.days_overdue {
            1..=3 => overdue_1_3_count += account.missed_count,
            4..=7 => overdue_4_7_count += account.missed_count,
            _ => overdue_8_plus_count += account.missed_count,
        }
    }

    Ok(DueOverdueSummary {
        date: date.to_string(),
        due_today_count: today.items.len() as i64,
        pending_today_count: today.pending_count,
        overdue_1_3_count,
        overdue_4_7_count,
        overdue_8_plus_count,
        total_overdue_count: overdue_1_3_count + overdue_4_7_count + overdue_8_plus_count,
        accounts,
    })
}

#[tauri::command]
pub async fn get_due_overdue(
    db: tauri::State<'_, crate::db::Db>,
    date: String,
) -> Result<DueOverdueSummary, String> {
    get_due_overdue_impl(&db.get(), &date)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::customers::tests_support::create_test_customer;
    use crate::finance::tests_support::{
        create_test_finance_account, create_test_finance_account_with_schedule,
    };

    async fn setup() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn buckets_missed_installments_by_oldest_unpaid_day() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Rathika").await;

        // Daily account starting 2026-08-01, installment 100, principal 1000 (10 installments).
        // As of 2026-08-06, due dates 08-01..08-05 are all in the past (5 days), none paid.
        // Oldest unpaid = 08-01, which is 5 days before 08-06 => "4-7" bucket.
        let account =
            create_test_finance_account(&pool, customer_id, 1_000, 0, "daily", 100, "2026-08-01")
                .await;

        let summary = get_due_overdue_impl(&pool, "2026-08-06").await.unwrap();

        assert_eq!(summary.accounts.len(), 1);
        let missed = &summary.accounts[0];
        assert_eq!(missed.finance_account_id, account.id);
        assert_eq!(missed.missed_count, 5);
        assert_eq!(missed.missed_amount, 500);
        assert_eq!(missed.days_overdue, 5);
        assert_eq!(missed.oldest_due_date, "2026-08-01");

        assert_eq!(summary.overdue_1_3_count, 0);
        assert_eq!(summary.overdue_4_7_count, 5);
        assert_eq!(summary.overdue_8_plus_count, 0);
        assert_eq!(summary.total_overdue_count, 5);

        // Today (08-06) also has its own due installment, separate from the backlog.
        assert_eq!(summary.due_today_count, 1);
        assert_eq!(summary.pending_today_count, 1);
    }

    #[tokio::test]
    async fn paying_the_oldest_missed_installment_drops_it_from_the_backlog() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account =
            create_test_finance_account(&pool, customer_id, 300, 0, "daily", 100, "2026-08-01")
                .await;

        let before = get_due_overdue_impl(&pool, "2026-08-05").await.unwrap();
        let oldest_schedule_id = before.accounts[0].oldest_schedule_id;

        sqlx::query(
            "INSERT INTO payments (payment_code, finance_account_id, payment_schedule_id, amount, payment_type, payment_mode, payment_date)
             VALUES ('PAY-000001', ?, ?, 100, 'full', 'cash', '2026-08-05')",
        )
        .bind(account.id)
        .bind(oldest_schedule_id)
        .execute(&pool)
        .await
        .unwrap();

        let after = get_due_overdue_impl(&pool, "2026-08-05").await.unwrap();
        // Oldest unpaid installment is now 08-02 instead of 08-01.
        assert_eq!(after.accounts[0].oldest_due_date, "2026-08-02");
        assert_eq!(after.accounts[0].missed_count, before.accounts[0].missed_count - 1);
    }

    #[tokio::test]
    async fn a_partial_collection_still_clears_the_day_from_the_backlog() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account =
            create_test_finance_account(&pool, customer_id, 300, 0, "daily", 100, "2026-08-01")
                .await;

        let before = get_due_overdue_impl(&pool, "2026-08-05").await.unwrap();
        let oldest_schedule_id = before.accounts[0].oldest_schedule_id;

        // Only 40 of the 100 expected — a token/partial collection, not the
        // full amount.
        sqlx::query(
            "INSERT INTO payments (payment_code, finance_account_id, payment_schedule_id, amount, payment_type, payment_mode, payment_date)
             VALUES ('PAY-000001', ?, ?, 40, 'partial', 'cash', '2026-08-05')",
        )
        .bind(account.id)
        .bind(oldest_schedule_id)
        .execute(&pool)
        .await
        .unwrap();

        let after = get_due_overdue_impl(&pool, "2026-08-05").await.unwrap();
        // 08-01 is no longer in the backlog even though it wasn't fully
        // collected — a collection was made, so it's not "due" anymore. The
        // shortfall still lands in the account's outstanding balance, just
        // not in the day-by-day missed list.
        assert_eq!(after.accounts[0].oldest_due_date, "2026-08-02");
        assert_eq!(after.accounts[0].missed_count, before.accounts[0].missed_count - 1);
        assert_eq!(after.accounts[0].outstanding_balance, 300 - 40);
    }

    #[tokio::test]
    async fn weekly_account_with_a_chosen_collection_day_is_detected_as_overdue() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Sarbudeen").await;

        // Start date (2026-08-04) is a Tuesday, but collection day is set to
        // Monday (0) — the first due date should fall on the following
        // Monday (08-10), not on the start date itself, proving overdue
        // detection follows the chosen collection day rather than the start
        // date's own weekday.
        let account = create_test_finance_account_with_schedule(
            &pool,
            customer_id,
            300,
            0,
            "weekly",
            Some(0),
            "2026-08-04",
            "2026-08-24",
        )
        .await;

        let summary = get_due_overdue_impl(&pool, "2026-08-26").await.unwrap();

        assert_eq!(summary.accounts.len(), 1);
        let missed = &summary.accounts[0];
        assert_eq!(missed.finance_account_id, account.id);
        assert_eq!(missed.oldest_due_date, "2026-08-10"); // first Monday on/after start
        assert_eq!(missed.missed_count, 3); // 08-10, 08-17, 08-24
        assert_eq!(missed.missed_amount, 300);
        assert_eq!(summary.overdue_8_plus_count, 3);
    }

    #[tokio::test]
    async fn monthly_account_with_a_chosen_collection_day_is_detected_as_overdue() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Jayalakshmi").await;

        // Start date (2026-01-15) is the 15th, but collection day is set to
        // the 1st — the first due date should be 2026-02-01 (the first 1st
        // on/after the start date), not 2026-01-15.
        let account = create_test_finance_account_with_schedule(
            &pool,
            customer_id,
            300,
            0,
            "monthly",
            Some(1),
            "2026-01-15",
            "2026-04-01",
        )
        .await;

        let summary = get_due_overdue_impl(&pool, "2026-04-05").await.unwrap();

        assert_eq!(summary.accounts.len(), 1);
        let missed = &summary.accounts[0];
        assert_eq!(missed.finance_account_id, account.id);
        assert_eq!(missed.oldest_due_date, "2026-02-01");
        assert_eq!(missed.missed_count, 3); // 02-01, 03-01, 04-01
        assert_eq!(missed.missed_amount, 300);
        assert_eq!(summary.overdue_8_plus_count, 3);
    }
}
