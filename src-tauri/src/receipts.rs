use serde::Serialize;
use sqlx::SqlitePool;

#[derive(Serialize, sqlx::FromRow)]
pub struct ReceiptDetail {
    pub id: i64,
    pub receipt_code: String,
    pub payment_id: i64,
    pub payment_code: String,
    pub customer_id: i64,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub finance_account_id: i64,
    pub finance_code: String,
    pub previous_balance: i64,
    pub amount_received: i64,
    pub remaining_balance: i64,
    pub payment_mode: String,
    pub payment_date: String,
    pub collected_at: String,
    pub printed_at: Option<String>,
    pub created_at: String,
}

const RECEIPT_DETAIL_QUERY: &str = "
    WITH ledger AS (
        SELECT
            p.id AS payment_id,
            p.finance_account_id,
            p.amount,
            fa.principal_amount AS total_payable,
            SUM(p.amount) OVER (
                PARTITION BY p.finance_account_id ORDER BY p.id
            ) AS running_collected
        FROM payments p
        JOIN finance_accounts fa ON fa.id = p.finance_account_id
    )
    SELECT
        r.id,
        r.receipt_code,
        r.payment_id,
        p.payment_code,
        c.id AS customer_id,
        c.name AS customer_name,
        c.phone AS customer_phone,
        fa.id AS finance_account_id,
        fa.finance_code,
        (l.total_payable - l.running_collected + l.amount) AS previous_balance,
        l.amount AS amount_received,
        (l.total_payable - l.running_collected) AS remaining_balance,
        p.payment_mode,
        p.payment_date,
        p.collected_at,
        r.printed_at,
        r.created_at
    FROM receipts r
    JOIN payments p ON p.id = r.payment_id
    JOIN ledger l ON l.payment_id = p.id
    JOIN finance_accounts fa ON fa.id = p.finance_account_id
    JOIN customers c ON c.id = fa.customer_id
";

async fn list_receipts_impl(pool: &SqlitePool) -> Result<Vec<ReceiptDetail>, sqlx::Error> {
    let query = format!("{RECEIPT_DETAIL_QUERY} ORDER BY r.id DESC");
    sqlx::query_as::<_, ReceiptDetail>(&query).fetch_all(pool).await
}

async fn get_receipt_impl(pool: &SqlitePool, id: i64) -> Result<ReceiptDetail, sqlx::Error> {
    let query = format!("{RECEIPT_DETAIL_QUERY} WHERE r.id = ?");
    sqlx::query_as::<_, ReceiptDetail>(&query)
        .bind(id)
        .fetch_one(pool)
        .await
}

async fn mark_receipt_printed_impl(pool: &SqlitePool, id: i64) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE receipts SET printed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    )
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn list_receipts(db: tauri::State<'_, crate::db::Db>) -> Result<Vec<ReceiptDetail>, String> {
    list_receipts_impl(&db.get()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_receipt(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<ReceiptDetail, String> {
    get_receipt_impl(&db.get(), id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mark_receipt_printed(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<(), String> {
    mark_receipt_printed_impl(&db.get(), id)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::customers::tests_support::create_test_customer;
    use crate::finance::tests_support::create_test_finance_account;
    use crate::payments::{create_payment_impl, PaymentInput};

    async fn setup() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn receipt_reflects_correct_previous_and_remaining_balance() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account = create_test_finance_account(
            &pool, customer_id, 1_000, 0, "daily", 100, "2026-08-05",
        )
        .await;

        create_payment_impl(
            &pool,
            &PaymentInput {
                finance_account_id: account.id,
                payment_schedule_id: None,
                amount: 100,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-05".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        let receipts = list_receipts_impl(&pool).await.unwrap();
        assert_eq!(receipts.len(), 1);
        assert_eq!(receipts[0].previous_balance, 1_000);
        assert_eq!(receipts[0].amount_received, 100);
        assert_eq!(receipts[0].remaining_balance, 900);
        assert_eq!(receipts[0].customer_name, "Faisal");
        assert_eq!(receipts[0].printed_at, None);

        mark_receipt_printed_impl(&pool, receipts[0].id).await.unwrap();
        let fetched = get_receipt_impl(&pool, receipts[0].id).await.unwrap();
        assert!(fetched.printed_at.is_some());
    }
}
