use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

#[derive(Serialize, sqlx::FromRow)]
pub struct Payment {
    pub id: i64,
    pub payment_code: String,
    pub finance_account_id: i64,
    pub payment_schedule_id: Option<i64>,
    pub amount: i64,
    pub payment_type: String,
    pub payment_mode: String,
    pub reverses_payment_id: Option<i64>,
    pub payment_date: String,
    pub collected_at: String,
    pub notes: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct LedgerEntry {
    pub id: i64,
    pub payment_code: String,
    pub finance_account_id: i64,
    pub finance_code: String,
    pub customer_id: i64,
    pub customer_name: String,
    pub amount: i64,
    pub payment_type: String,
    pub payment_mode: String,
    pub reverses_payment_id: Option<i64>,
    pub payment_date: String,
    pub collected_at: String,
    pub notes: Option<String>,
    pub previous_balance: i64,
    pub new_balance: i64,
}

#[derive(Deserialize)]
pub struct PaymentInput {
    pub finance_account_id: i64,
    pub payment_schedule_id: Option<i64>,
    pub amount: i64,
    pub payment_type: String,
    pub payment_mode: String,
    pub payment_date: String,
    pub notes: Option<String>,
}

/// Edits an existing payment's own fields (amount, type, mode, date, notes).
/// Deliberately excludes `finance_account_id`/`payment_schedule_id` — moving a
/// payment to a different account/schedule is out of scope. Callers must not
/// use this on a `reversal`-type row: reversals are system-generated
/// corrections tied to `reverses_payment_id`, not freely-editable payments.
#[derive(Deserialize)]
pub struct PaymentUpdateInput {
    pub id: i64,
    pub amount: i64,
    pub payment_type: String,
    pub payment_mode: String,
    pub payment_date: String,
    pub notes: Option<String>,
}

fn payment_code_for(payment_type: &str, id: i64) -> String {
    if payment_type == "reversal" {
        format!("REV-{id:06}")
    } else {
        format!("PAY-{id:06}")
    }
}

async fn generate_receipt_for_payment(
    tx: &mut sqlx::SqliteConnection,
    payment_id: i64,
    payment_date: &str,
) -> Result<(), sqlx::Error> {
    let date_compact = payment_date.replace('-', "");
    let like_pattern = format!("RCP-{date_compact}-%");

    let existing_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM receipts WHERE receipt_code LIKE ?")
            .bind(&like_pattern)
            .fetch_one(&mut *tx)
            .await?;

    let receipt_code = format!("RCP-{date_compact}-{:03}", existing_count + 1);

    sqlx::query("INSERT INTO receipts (receipt_code, payment_id) VALUES (?, ?)")
        .bind(&receipt_code)
        .bind(payment_id)
        .execute(&mut *tx)
        .await?;

    Ok(())
}

/// Keeps `finance_accounts.status` in sync with the derived balance: a
/// balance that reaches zero completes the account, and a reversal that
/// reopens it flips it back to active. Other statuses (overdue, closed) are
/// left alone since those aren't purely balance-driven.
pub(crate) async fn sync_finance_status_with_balance(
    tx: &mut sqlx::SqliteConnection,
    finance_account_id: i64,
) -> Result<(), sqlx::Error> {
    let outstanding: i64 = sqlx::query_scalar(
        "SELECT outstanding_balance FROM finance_account_balances WHERE finance_account_id = ?",
    )
    .bind(finance_account_id)
    .fetch_one(&mut *tx)
    .await?;

    let status: String = sqlx::query_scalar("SELECT status FROM finance_accounts WHERE id = ?")
        .bind(finance_account_id)
        .fetch_one(&mut *tx)
        .await?;

    let new_status = if outstanding <= 0 && status == "active" {
        Some("completed")
    } else if outstanding > 0 && status == "completed" {
        Some("active")
    } else {
        None
    };

    if let Some(new_status) = new_status {
        sqlx::query(
            "UPDATE finance_accounts SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        )
        .bind(new_status)
        .bind(finance_account_id)
        .execute(&mut *tx)
        .await?;
    }

    Ok(())
}

async fn get_payment_impl(pool: &SqlitePool, id: i64) -> Result<Payment, sqlx::Error> {
    sqlx::query_as::<_, Payment>("SELECT * FROM payments WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
}

pub(crate) async fn create_payment_impl(
    pool: &SqlitePool,
    input: &PaymentInput,
) -> Result<Payment, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO payments (
            payment_code, finance_account_id, payment_schedule_id, amount,
            payment_type, payment_mode, payment_date, notes
         ) VALUES ('', ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(input.finance_account_id)
    .bind(input.payment_schedule_id)
    .bind(input.amount)
    .bind(&input.payment_type)
    .bind(&input.payment_mode)
    .bind(&input.payment_date)
    .bind(&input.notes)
    .fetch_one(&mut *tx)
    .await?;

    let payment_code = payment_code_for(&input.payment_type, id);

    sqlx::query("UPDATE payments SET payment_code = ? WHERE id = ?")
        .bind(&payment_code)
        .bind(id)
        .execute(&mut *tx)
        .await?;

    generate_receipt_for_payment(&mut tx, id, &input.payment_date).await?;
    sync_finance_status_with_balance(&mut tx, input.finance_account_id).await?;

    tx.commit().await?;

    get_payment_impl(pool, id).await
}

pub(crate) async fn update_payment_impl(
    pool: &SqlitePool,
    input: &PaymentUpdateInput,
) -> Result<Payment, sqlx::Error> {
    let existing = get_payment_impl(pool, input.id).await?;

    let mut tx = pool.begin().await?;

    sqlx::query(
        "UPDATE payments SET amount = ?, payment_type = ?, payment_mode = ?, payment_date = ?, notes = ? WHERE id = ?",
    )
    .bind(input.amount)
    .bind(&input.payment_type)
    .bind(&input.payment_mode)
    .bind(&input.payment_date)
    .bind(&input.notes)
    .bind(input.id)
    .execute(&mut *tx)
    .await?;

    // Amount changes shift the account's outstanding balance, which can flip
    // active/completed status just like a fresh payment or reversal does.
    sync_finance_status_with_balance(&mut tx, existing.finance_account_id).await?;

    tx.commit().await?;

    get_payment_impl(pool, input.id).await
}

async fn reverse_payment_impl(
    pool: &SqlitePool,
    payment_id: i64,
    reversal_date: &str,
    notes: Option<String>,
) -> Result<Payment, sqlx::Error> {
    let original = get_payment_impl(pool, payment_id).await?;

    let mut tx = pool.begin().await?;

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO payments (
            payment_code, finance_account_id, payment_schedule_id, amount,
            payment_type, payment_mode, reverses_payment_id, payment_date, notes
         ) VALUES ('', ?, ?, ?, 'reversal', ?, ?, ?, ?) RETURNING id",
    )
    .bind(original.finance_account_id)
    .bind(original.payment_schedule_id)
    .bind(-original.amount)
    .bind(&original.payment_mode)
    .bind(original.id)
    .bind(reversal_date)
    .bind(&notes)
    .fetch_one(&mut *tx)
    .await?;

    let payment_code = payment_code_for("reversal", id);

    sqlx::query("UPDATE payments SET payment_code = ? WHERE id = ?")
        .bind(&payment_code)
        .bind(id)
        .execute(&mut *tx)
        .await?;

    generate_receipt_for_payment(&mut tx, id, reversal_date).await?;
    sync_finance_status_with_balance(&mut tx, original.finance_account_id).await?;

    tx.commit().await?;

    get_payment_impl(pool, id).await
}

async fn list_ledger_impl(
    pool: &SqlitePool,
    finance_account_id: Option<i64>,
    customer_id: Option<i64>,
) -> Result<Vec<LedgerEntry>, sqlx::Error> {
    let query = "
        WITH ledger AS (
            SELECT
                p.id,
                p.payment_code,
                p.finance_account_id,
                fa.finance_code,
                fa.customer_id,
                c.name AS customer_name,
                p.amount,
                p.payment_type,
                p.payment_mode,
                p.reverses_payment_id,
                p.payment_date,
                p.collected_at,
                p.notes,
                fa.principal_amount AS total_payable,
                SUM(p.amount) OVER (
                    PARTITION BY p.finance_account_id ORDER BY p.id
                ) AS running_collected
            FROM payments p
            JOIN finance_accounts fa ON fa.id = p.finance_account_id
            JOIN customers c ON c.id = fa.customer_id
            WHERE (?1 IS NULL OR p.finance_account_id = ?1)
              AND (?2 IS NULL OR fa.customer_id = ?2)
        )
        SELECT
            id, payment_code, finance_account_id, finance_code, customer_id, customer_name,
            amount, payment_type, payment_mode, reverses_payment_id, payment_date, collected_at, notes,
            (total_payable - running_collected + amount) AS previous_balance,
            (total_payable - running_collected) AS new_balance
        FROM ledger
        ORDER BY id DESC
    ";

    sqlx::query_as::<_, LedgerEntry>(query)
        .bind(finance_account_id)
        .bind(customer_id)
        .fetch_all(pool)
        .await
}

#[tauri::command]
pub async fn create_payment(
    db: tauri::State<'_, crate::db::Db>,
    input: PaymentInput,
) -> Result<Payment, String> {
    create_payment_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_payment(
    db: tauri::State<'_, crate::db::Db>,
    input: PaymentUpdateInput,
) -> Result<Payment, String> {
    update_payment_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reverse_payment(
    db: tauri::State<'_, crate::db::Db>,
    payment_id: i64,
    reversal_date: String,
    notes: Option<String>,
) -> Result<Payment, String> {
    reverse_payment_impl(&db.get(), payment_id, &reversal_date, notes)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_ledger(
    db: tauri::State<'_, crate::db::Db>,
    finance_account_id: Option<i64>,
    customer_id: Option<i64>,
) -> Result<Vec<LedgerEntry>, String> {
    list_ledger_impl(&db.get(), finance_account_id, customer_id)
        .await
        .map_err(|e| e.to_string())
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

    async fn create_test_finance_account(pool: &SqlitePool, customer_id: i64) -> i64 {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO finance_accounts (finance_code, customer_id, principal_amount, interest_amount, collection_frequency, installment_amount, start_date)
             VALUES ('FIN-00001', ?, 1000000, 100000, 'daily', 10000, '2026-08-05') RETURNING id",
        )
        .bind(customer_id)
        .fetch_one(pool)
        .await
        .unwrap();
        id
    }

    #[tokio::test]
    async fn create_payment_updates_ledger_and_generates_receipt() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let finance_account_id = create_test_finance_account(&pool, customer_id).await;

        let payment = create_payment_impl(
            &pool,
            &PaymentInput {
                finance_account_id,
                payment_schedule_id: None,
                amount: 10_000,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-05".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(payment.payment_code, "PAY-000001");

        let receipt_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM receipts")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(receipt_count, 1);

        let ledger = list_ledger_impl(&pool, Some(finance_account_id), None)
            .await
            .unwrap();
        assert_eq!(ledger.len(), 1);
        assert_eq!(ledger[0].previous_balance, 1_000_000);
        assert_eq!(ledger[0].new_balance, 990_000);
    }

    #[tokio::test]
    async fn update_payment_changes_amount_and_recomputes_balance() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let finance_account_id = create_test_finance_account(&pool, customer_id).await;

        let payment = create_payment_impl(
            &pool,
            &PaymentInput {
                finance_account_id,
                payment_schedule_id: None,
                amount: 10_000,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-05".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        let updated = update_payment_impl(
            &pool,
            &PaymentUpdateInput {
                id: payment.id,
                amount: 25_000,
                payment_type: "partial".to_string(),
                payment_mode: "upi".to_string(),
                payment_date: "2026-08-06".to_string(),
                notes: Some("corrected amount".to_string()),
            },
        )
        .await
        .unwrap();

        assert_eq!(updated.amount, 25_000);
        assert_eq!(updated.payment_type, "partial");
        assert_eq!(updated.payment_mode, "upi");
        assert_eq!(updated.payment_date, "2026-08-06");
        assert_eq!(updated.notes, Some("corrected amount".to_string()));
        // payment_code must stay stable across an edit — only the reversal
        // path ever mints a REV- code.
        assert_eq!(updated.payment_code, "PAY-000001");

        let ledger = list_ledger_impl(&pool, Some(finance_account_id), None)
            .await
            .unwrap();
        assert_eq!(ledger[0].new_balance, 1_000_000 - 25_000);
    }

    #[tokio::test]
    async fn reversal_never_deletes_original_and_restores_balance() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let finance_account_id = create_test_finance_account(&pool, customer_id).await;

        let payment = create_payment_impl(
            &pool,
            &PaymentInput {
                finance_account_id,
                payment_schedule_id: None,
                amount: 10_000,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-05".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        let reversal = reverse_payment_impl(
            &pool,
            payment.id,
            "2026-08-06",
            Some("entered wrong amount".to_string()),
        )
        .await
        .unwrap();

        assert_eq!(reversal.payment_code, "REV-000002");
        assert_eq!(reversal.amount, -10_000);
        assert_eq!(reversal.reverses_payment_id, Some(payment.id));

        // Original row must still exist untouched.
        let original_still_present = get_payment_impl(&pool, payment.id).await.unwrap();
        assert_eq!(original_still_present.amount, 10_000);

        let total_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM payments")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(total_rows, 2);

        let ledger = list_ledger_impl(&pool, Some(finance_account_id), None)
            .await
            .unwrap();
        // Ledger is ordered newest-first; the reversal is now the latest entry.
        assert_eq!(ledger[0].id, reversal.id);
        // After reversal, outstanding should be back to the full payable amount.
        assert_eq!(ledger[0].new_balance, 1_000_000);
    }

    #[tokio::test]
    async fn full_payment_completes_account_and_reversal_reopens_it() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let finance_account_id = create_test_finance_account(&pool, customer_id).await;

        let payment = create_payment_impl(
            &pool,
            &PaymentInput {
                finance_account_id,
                payment_schedule_id: None,
                amount: 1_000_000,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-05".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        let status: String = sqlx::query_scalar("SELECT status FROM finance_accounts WHERE id = ?")
            .bind(finance_account_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(status, "completed");

        reverse_payment_impl(&pool, payment.id, "2026-08-06", None)
            .await
            .unwrap();

        let status_after: String =
            sqlx::query_scalar("SELECT status FROM finance_accounts WHERE id = ?")
                .bind(finance_account_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status_after, "active");
    }
}
