use serde::Serialize;
use sqlx::SqlitePool;

#[derive(Serialize, sqlx::FromRow)]
pub struct TodaysCollectionItem {
    pub schedule_id: i64,
    pub finance_account_id: i64,
    pub finance_code: String,
    pub customer_id: i64,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub collection_frequency: String,
    pub total_payable: i64,
    pub expected_amount: i64,
    pub collected_amount: i64,
    pub outstanding_balance: i64,
    pub installment_amount: i64,
}

#[derive(Serialize)]
pub struct TodaysCollectionSummary {
    pub date: String,
    pub expected: i64,
    pub collected: i64,
    pub pending: i64,
    /// Installments with nothing collected against them yet — whether a
    /// collection was *made* at all, not whether it fully covers the
    /// expected amount (a partial collection still counts as done).
    pub pending_count: i64,
    pub progress_percent: f64,
    pub items: Vec<TodaysCollectionItem>,
}

pub(crate) async fn get_todays_collection_impl(
    pool: &SqlitePool,
    date: &str,
) -> Result<TodaysCollectionSummary, sqlx::Error> {
    let items = sqlx::query_as::<_, TodaysCollectionItem>(
        "SELECT
            ps.id AS schedule_id,
            ps.finance_account_id,
            fa.finance_code,
            c.id AS customer_id,
            c.name AS customer_name,
            c.phone AS customer_phone,
            fa.collection_frequency,
            fa.principal_amount AS total_payable,
            ps.expected_amount,
            CAST(COALESCE(SUM(p.amount), 0) AS INTEGER) AS collected_amount,
            fab.outstanding_balance,
            fa.installment_amount
         FROM payment_schedule ps
         JOIN finance_accounts fa ON fa.id = ps.finance_account_id
         JOIN customers c ON c.id = fa.customer_id
         JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         LEFT JOIN payments p ON p.payment_schedule_id = ps.id
         WHERE ps.due_date = ?1
         GROUP BY ps.id
         ORDER BY c.name",
    )
    .bind(date)
    .fetch_all(pool)
    .await?;

    let expected: i64 = items.iter().map(|i| i.expected_amount).sum();
    let collected: i64 = items
        .iter()
        .map(|i| i.collected_amount.min(i.expected_amount))
        .sum();
    let pending = (expected - collected).max(0);
    let pending_count = items.iter().filter(|i| i.collected_amount <= 0).count() as i64;
    let progress_percent = if expected > 0 {
        (collected as f64 / expected as f64) * 100.0
    } else {
        0.0
    };

    Ok(TodaysCollectionSummary {
        date: date.to_string(),
        expected,
        collected,
        pending,
        pending_count,
        progress_percent,
        items,
    })
}

#[tauri::command]
pub async fn get_todays_collection(
    db: tauri::State<'_, crate::db::Db>,
    date: String,
) -> Result<TodaysCollectionSummary, String> {
    get_todays_collection_impl(&db.get(), &date)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::customers::tests_support::create_test_customer;
    use crate::finance::tests_support::create_test_finance_account;

    async fn setup() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn daily_schedule_shows_up_today_and_updates_after_payment() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;

        // principal 10,000 paise + 0 interest, daily installments of 100 paise
        // => 100 due dates starting 2026-08-05, so today's row exists.
        let account = create_test_finance_account(
            &pool,
            customer_id,
            10_000,
            0,
            "daily",
            100,
            "2026-08-05",
        )
        .await;

        let summary = get_todays_collection_impl(&pool, "2026-08-05")
            .await
            .unwrap();
        assert_eq!(summary.items.len(), 1);
        assert_eq!(summary.expected, 100);
        assert_eq!(summary.collected, 0);
        assert_eq!(summary.pending, 100);
        assert_eq!(summary.pending_count, 1);

        sqlx::query(
            "INSERT INTO payments (payment_code, finance_account_id, payment_schedule_id, amount, payment_type, payment_mode, payment_date)
             VALUES ('PAY-000001', ?, ?, 100, 'full', 'cash', '2026-08-05')",
        )
        .bind(account.id)
        .bind(summary.items[0].schedule_id)
        .execute(&pool)
        .await
        .unwrap();

        let summary_after = get_todays_collection_impl(&pool, "2026-08-05")
            .await
            .unwrap();
        assert_eq!(summary_after.collected, 100);
        assert_eq!(summary_after.pending, 0);
        assert_eq!(summary_after.pending_count, 0);
        assert_eq!(summary_after.progress_percent, 100.0);
    }

    #[tokio::test]
    async fn a_partial_collection_still_clears_the_pending_count() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Rathika").await;

        let account = create_test_finance_account(
            &pool,
            customer_id,
            10_000,
            0,
            "daily",
            100,
            "2026-08-05",
        )
        .await;

        let summary = get_todays_collection_impl(&pool, "2026-08-05")
            .await
            .unwrap();

        // Only 40 of the 100 expected — a token/partial collection.
        sqlx::query(
            "INSERT INTO payments (payment_code, finance_account_id, payment_schedule_id, amount, payment_type, payment_mode, payment_date)
             VALUES ('PAY-000001', ?, ?, 40, 'partial', 'cash', '2026-08-05')",
        )
        .bind(account.id)
        .bind(summary.items[0].schedule_id)
        .execute(&pool)
        .await
        .unwrap();

        let summary_after = get_todays_collection_impl(&pool, "2026-08-05")
            .await
            .unwrap();
        // The rupee shortfall is still tracked accurately...
        assert_eq!(summary_after.pending, 60);
        // ...but a collection was made, so it no longer counts as pending.
        assert_eq!(summary_after.pending_count, 0);
    }
}
