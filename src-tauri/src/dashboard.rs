use chrono::NaiveDate;
use serde::Serialize;
use sqlx::SqlitePool;

use crate::collection::get_todays_collection_impl;
use crate::due_overdue::{get_due_overdue_impl, MissedAccount};

#[derive(Serialize, sqlx::FromRow)]
pub struct RecentPayment {
    pub id: i64,
    pub payment_code: String,
    pub customer_name: String,
    pub finance_code: String,
    pub amount: i64,
    pub payment_mode: String,
    pub payment_date: String,
    pub collected_at: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct NearingCompletionAccount {
    pub finance_account_id: i64,
    pub finance_code: String,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub outstanding_balance: i64,
    pub installment_amount: i64,
}

pub(crate) async fn nearing_completion_impl(
    pool: &SqlitePool,
    limit: i64,
) -> Result<Vec<NearingCompletionAccount>, sqlx::Error> {
    sqlx::query_as::<_, NearingCompletionAccount>(
        "SELECT
            fa.id AS finance_account_id,
            fa.finance_code,
            c.name AS customer_name,
            c.phone AS customer_phone,
            fab.outstanding_balance,
            fa.installment_amount
         FROM finance_accounts fa
         JOIN customers c ON c.id = fa.customer_id
         JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         WHERE fa.status = 'active'
           AND fab.outstanding_balance > 0
           AND fab.outstanding_balance <= fa.installment_amount * 3
         ORDER BY fab.outstanding_balance ASC
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
}

#[derive(Serialize)]
pub struct DailyCollectionPoint {
    pub date: String,
    pub amount: i64,
}

#[derive(Serialize)]
pub struct DashboardSummary {
    pub total_customers: i64,
    pub active_finance_accounts: i64,
    pub total_amount_financed: i64,
    pub total_amount_collected: i64,
    pub total_outstanding: i64,
    pub todays_expected_collection: i64,
    pub todays_collection: i64,
    pub todays_pending: i64,
    pub overdue_amount: i64,
    pub interest_profit: i64,
    pub recent_payments: Vec<RecentPayment>,
    pub overdue_customers: Vec<MissedAccount>,
    pub nearing_completion: Vec<NearingCompletionAccount>,
    pub daily_collection_trend: Vec<DailyCollectionPoint>,
}

async fn daily_collection_trend_impl(
    pool: &SqlitePool,
    today: &str,
) -> Result<Vec<DailyCollectionPoint>, sqlx::Error> {
    let today_date = NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .map_err(|e| sqlx::Error::Protocol(format!("invalid date: {e}")))?;
    let start_date = today_date - chrono::Duration::days(13);

    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT payment_date, CAST(SUM(amount) AS INTEGER)
         FROM payments
         WHERE payment_date >= ?1 AND payment_date <= ?2
         GROUP BY payment_date",
    )
    .bind(start_date.format("%Y-%m-%d").to_string())
    .bind(today)
    .fetch_all(pool)
    .await?;

    let by_date: std::collections::HashMap<String, i64> = rows.into_iter().collect();

    Ok((0..14)
        .map(|i| {
            let date = (start_date + chrono::Duration::days(i))
                .format("%Y-%m-%d")
                .to_string();
            let amount = by_date.get(&date).copied().unwrap_or(0);
            DailyCollectionPoint { date, amount }
        })
        .collect())
}

async fn get_dashboard_summary_impl(
    pool: &SqlitePool,
    today: &str,
) -> Result<DashboardSummary, sqlx::Error> {
    let total_customers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM customers")
        .fetch_one(pool)
        .await?;

    let active_finance_accounts: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM finance_accounts WHERE status = 'active'")
            .fetch_one(pool)
            .await?;

    let (total_amount_financed, interest_profit): (i64, i64) = sqlx::query_as(
        "SELECT CAST(COALESCE(SUM(principal_amount),0) AS INTEGER), CAST(COALESCE(SUM(interest_amount),0) AS INTEGER) FROM finance_accounts",
    )
    .fetch_one(pool)
    .await?;

    let total_amount_collected: i64 =
        sqlx::query_scalar("SELECT CAST(COALESCE(SUM(amount),0) AS INTEGER) FROM payments")
            .fetch_one(pool)
            .await?;

    let total_outstanding: i64 = sqlx::query_scalar(
        "SELECT CAST(COALESCE(SUM(outstanding_balance),0) AS INTEGER) FROM finance_account_balances",
    )
    .fetch_one(pool)
    .await?;

    let todays = get_todays_collection_impl(pool, today).await?;
    let overdue = get_due_overdue_impl(pool, today).await?;

    let recent_payments = sqlx::query_as::<_, RecentPayment>(
        "SELECT
            p.id, p.payment_code, c.name AS customer_name, fa.finance_code,
            p.amount, p.payment_mode, p.payment_date, p.collected_at
         FROM payments p
         JOIN finance_accounts fa ON fa.id = p.finance_account_id
         JOIN customers c ON c.id = fa.customer_id
         ORDER BY p.id DESC
         LIMIT 5",
    )
    .fetch_all(pool)
    .await?;

    let nearing_completion = nearing_completion_impl(pool, 5).await?;

    let daily_collection_trend = daily_collection_trend_impl(pool, today).await?;

    // The Due/Overdue page's own KPIs switched to installment counts (how
    // much matters less than whether a collection was made), but the
    // Dashboard's "Overdue Amount" is still a rupee figure — derived here
    // from the same per-account shortfalls rather than carried on
    // `DueOverdueSummary` itself.
    let overdue_amount: i64 = overdue.accounts.iter().map(|a| a.missed_amount).sum();
    let overdue_customers = overdue.accounts.into_iter().take(5).collect();

    Ok(DashboardSummary {
        total_customers,
        active_finance_accounts,
        total_amount_financed,
        total_amount_collected,
        total_outstanding,
        todays_expected_collection: todays.expected,
        todays_collection: todays.collected,
        todays_pending: todays.pending,
        overdue_amount,
        interest_profit,
        recent_payments,
        overdue_customers,
        nearing_completion,
        daily_collection_trend,
    })
}

#[tauri::command]
pub async fn get_dashboard_summary(
    db: tauri::State<'_, crate::db::Db>,
    date: String,
) -> Result<DashboardSummary, String> {
    get_dashboard_summary_impl(&db.get(), &date)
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
    async fn aggregates_headline_stats_and_trend_across_accounts() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account = create_test_finance_account(
            &pool, customer_id, 10_000, 1_000, "daily", 1_000, "2026-08-05",
        )
        .await;

        sqlx::query(
            "INSERT INTO payments (payment_code, finance_account_id, amount, payment_type, payment_mode, payment_date)
             VALUES ('PAY-000001', ?, 1000, 'full', 'cash', '2026-08-05')",
        )
        .bind(account.id)
        .execute(&pool)
        .await
        .unwrap();

        let summary = get_dashboard_summary_impl(&pool, "2026-08-05")
            .await
            .unwrap();

        assert_eq!(summary.total_customers, 1);
        assert_eq!(summary.active_finance_accounts, 1);
        assert_eq!(summary.total_amount_financed, 10_000);
        assert_eq!(summary.interest_profit, 1_000);
        assert_eq!(summary.total_amount_collected, 1_000);
        // principal 10,000 - collected 1,000 (interest excluded)
        assert_eq!(summary.total_outstanding, 9_000);
        assert_eq!(summary.recent_payments.len(), 1);
        assert_eq!(summary.recent_payments[0].customer_name, "Faisal");

        assert_eq!(summary.daily_collection_trend.len(), 14);
        let last_day = summary.daily_collection_trend.last().unwrap();
        assert_eq!(last_day.date, "2026-08-05");
        assert_eq!(last_day.amount, 1_000);
        let first_day = &summary.daily_collection_trend[0];
        assert_eq!(first_day.date, "2026-07-23");
        assert_eq!(first_day.amount, 0);
    }
}
