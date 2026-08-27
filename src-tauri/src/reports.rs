use serde::Serialize;
use sqlx::SqlitePool;

#[derive(Serialize, sqlx::FromRow)]
pub struct PeriodAmount {
    pub period: String,
    pub amount: i64,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct ModeAmount {
    pub payment_mode: String,
    pub amount: i64,
    pub count: i64,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct InterestProfitRow {
    pub finance_code: String,
    pub customer_name: String,
    pub principal_amount: i64,
    pub interest_amount: i64,
    pub amount_collected: i64,
    pub status: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct CompletedFinanceRow {
    pub finance_code: String,
    pub customer_name: String,
    pub principal_amount: i64,
    pub interest_amount: i64,
    pub total_payable: i64,
    pub completed_at: String,
}

fn group_expr(group_by: &str) -> &'static str {
    match group_by {
        "week" => "strftime('%Y-W%W', payment_date)",
        "month" => "strftime('%Y-%m', payment_date)",
        _ => "payment_date",
    }
}

async fn get_collection_report_impl(
    pool: &SqlitePool,
    start_date: &str,
    end_date: &str,
    group_by: &str,
) -> Result<Vec<PeriodAmount>, sqlx::Error> {
    let period = group_expr(group_by);
    let query = format!(
        "SELECT {period} AS period, CAST(SUM(amount) AS INTEGER) AS amount
         FROM payments
         WHERE payment_date >= ?1 AND payment_date <= ?2
         GROUP BY period
         ORDER BY period"
    );
    sqlx::query_as::<_, PeriodAmount>(&query)
        .bind(start_date)
        .bind(end_date)
        .fetch_all(pool)
        .await
}

async fn get_cash_vs_upi_report_impl(
    pool: &SqlitePool,
    start_date: &str,
    end_date: &str,
) -> Result<Vec<ModeAmount>, sqlx::Error> {
    sqlx::query_as::<_, ModeAmount>(
        "SELECT payment_mode, CAST(SUM(amount) AS INTEGER) AS amount, COUNT(*) AS count
         FROM payments
         WHERE payment_date >= ?1 AND payment_date <= ?2
         GROUP BY payment_mode
         ORDER BY amount DESC",
    )
    .bind(start_date)
    .bind(end_date)
    .fetch_all(pool)
    .await
}

async fn get_interest_profit_report_impl(
    pool: &SqlitePool,
) -> Result<Vec<InterestProfitRow>, sqlx::Error> {
    sqlx::query_as::<_, InterestProfitRow>(
        "SELECT
            fa.finance_code,
            c.name AS customer_name,
            fa.principal_amount,
            fa.interest_amount,
            fab.amount_collected,
            fa.status
         FROM finance_accounts fa
         JOIN customers c ON c.id = fa.customer_id
         JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         ORDER BY fa.created_at DESC",
    )
    .fetch_all(pool)
    .await
}

async fn list_completed_finance_impl(
    pool: &SqlitePool,
) -> Result<Vec<CompletedFinanceRow>, sqlx::Error> {
    sqlx::query_as::<_, CompletedFinanceRow>(
        "SELECT
            fa.finance_code,
            c.name AS customer_name,
            fa.principal_amount,
            fa.interest_amount,
            fa.principal_amount AS total_payable,
            fa.updated_at AS completed_at
         FROM finance_accounts fa
         JOIN customers c ON c.id = fa.customer_id
         WHERE fa.status = 'completed'
         ORDER BY fa.updated_at DESC",
    )
    .fetch_all(pool)
    .await
}

#[tauri::command]
pub async fn get_collection_report(
    db: tauri::State<'_, crate::db::Db>,
    start_date: String,
    end_date: String,
    group_by: String,
) -> Result<Vec<PeriodAmount>, String> {
    get_collection_report_impl(&db.get(), &start_date, &end_date, &group_by)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_cash_vs_upi_report(
    db: tauri::State<'_, crate::db::Db>,
    start_date: String,
    end_date: String,
) -> Result<Vec<ModeAmount>, String> {
    get_cash_vs_upi_report_impl(&db.get(), &start_date, &end_date)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_interest_profit_report(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<InterestProfitRow>, String> {
    get_interest_profit_report_impl(&db.get())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_completed_finance(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<CompletedFinanceRow>, String> {
    list_completed_finance_impl(&db.get())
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

    async fn pay(pool: &SqlitePool, finance_account_id: i64, amount: i64, mode: &str, date: &str) {
        create_payment_impl(
            pool,
            &PaymentInput {
                finance_account_id,
                payment_schedule_id: None,
                amount,
                payment_type: "full".to_string(),
                payment_mode: mode.to_string(),
                payment_date: date.to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn collection_report_groups_by_day_and_month() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account =
            create_test_finance_account(&pool, customer_id, 10_000, 0, "daily", 100, "2026-08-01")
                .await;

        pay(&pool, account.id, 100, "cash", "2026-08-01").await;
        pay(&pool, account.id, 100, "cash", "2026-08-01").await;
        pay(&pool, account.id, 100, "upi", "2026-08-15").await;

        let daily = get_collection_report_impl(&pool, "2026-08-01", "2026-08-31", "day")
            .await
            .unwrap();
        assert_eq!(daily.len(), 2);
        assert_eq!(daily[0].period, "2026-08-01");
        assert_eq!(daily[0].amount, 200);

        let monthly = get_collection_report_impl(&pool, "2026-08-01", "2026-08-31", "month")
            .await
            .unwrap();
        assert_eq!(monthly.len(), 1);
        assert_eq!(monthly[0].period, "2026-08");
        assert_eq!(monthly[0].amount, 300);
    }

    #[tokio::test]
    async fn cash_vs_upi_report_splits_by_mode() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account =
            create_test_finance_account(&pool, customer_id, 10_000, 0, "daily", 100, "2026-08-01")
                .await;

        pay(&pool, account.id, 100, "cash", "2026-08-01").await;
        pay(&pool, account.id, 200, "upi", "2026-08-02").await;
        pay(&pool, account.id, 300, "upi", "2026-08-03").await;

        let report = get_cash_vs_upi_report_impl(&pool, "2026-08-01", "2026-08-31")
            .await
            .unwrap();
        assert_eq!(report.len(), 2);
        let upi = report.iter().find(|r| r.payment_mode == "upi").unwrap();
        assert_eq!(upi.amount, 500);
        assert_eq!(upi.count, 2);
        let cash = report.iter().find(|r| r.payment_mode == "cash").unwrap();
        assert_eq!(cash.amount, 100);
    }

    #[tokio::test]
    async fn completed_finance_and_interest_profit_reports_reflect_status() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account =
            create_test_finance_account(&pool, customer_id, 1_000, 100, "daily", 1_100, "2026-08-01")
                .await;

        let interest_report = get_interest_profit_report_impl(&pool).await.unwrap();
        assert_eq!(interest_report.len(), 1);
        assert_eq!(interest_report[0].interest_amount, 100);
        assert_eq!(interest_report[0].status, "active");

        pay(&pool, account.id, 1_100, "cash", "2026-08-01").await;

        let completed = list_completed_finance_impl(&pool).await.unwrap();
        assert_eq!(completed.len(), 1);
        assert_eq!(completed[0].finance_code, account.finance_code);
        assert_eq!(completed[0].total_payable, 1_000);
    }
}
