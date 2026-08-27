use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::collection::{get_todays_collection_impl, TodaysCollectionItem};
use crate::dashboard::{nearing_completion_impl, NearingCompletionAccount};
use crate::due_overdue::{get_due_overdue_impl, MissedAccount};

#[derive(Serialize, sqlx::FromRow)]
pub struct CompletedAccount {
    pub finance_account_id: i64,
    pub finance_code: String,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub total_payable: i64,
    pub completed_at: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct ManualReminder {
    pub id: i64,
    pub customer_id: i64,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub finance_account_id: Option<i64>,
    pub message: String,
    pub status: String,
    pub scheduled_for: Option<String>,
    pub sent_at: Option<String>,
    pub created_at: String,
}

#[derive(Deserialize)]
pub struct ManualReminderInput {
    pub customer_id: i64,
    pub finance_account_id: Option<i64>,
    pub message: String,
    pub scheduled_for: Option<String>,
}

#[derive(Serialize)]
pub struct RemindersFeed {
    pub today_unpaid: Vec<TodaysCollectionItem>,
    pub missed_3_plus: Vec<MissedAccount>,
    pub missed_7_plus: Vec<MissedAccount>,
    pub nearing_completion: Vec<NearingCompletionAccount>,
    pub recently_completed: Vec<CompletedAccount>,
    pub manual_reminders: Vec<ManualReminder>,
}

const MANUAL_REMINDER_QUERY: &str = "
    SELECT
        r.id, r.customer_id, c.name AS customer_name, c.phone AS customer_phone,
        r.finance_account_id, r.message, r.status, r.scheduled_for, r.sent_at, r.created_at
    FROM reminders r
    JOIN customers c ON c.id = r.customer_id
    WHERE r.reminder_type = 'manual'
";

async fn list_manual_reminders_impl(pool: &SqlitePool) -> Result<Vec<ManualReminder>, sqlx::Error> {
    let query = format!("{MANUAL_REMINDER_QUERY} ORDER BY r.id DESC");
    sqlx::query_as::<_, ManualReminder>(&query).fetch_all(pool).await
}

async fn create_manual_reminder_impl(
    pool: &SqlitePool,
    input: &ManualReminderInput,
) -> Result<ManualReminder, sqlx::Error> {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO reminders (customer_id, finance_account_id, reminder_type, channel, message, scheduled_for)
         VALUES (?, ?, 'manual', 'manual', ?, ?) RETURNING id",
    )
    .bind(input.customer_id)
    .bind(input.finance_account_id)
    .bind(&input.message)
    .bind(&input.scheduled_for)
    .fetch_one(pool)
    .await?;

    let query = format!("{MANUAL_REMINDER_QUERY} AND r.id = ?");
    sqlx::query_as::<_, ManualReminder>(&query)
        .bind(id)
        .fetch_one(pool)
        .await
}

async fn set_reminder_status_impl(
    pool: &SqlitePool,
    id: i64,
    status: &str,
) -> Result<(), sqlx::Error> {
    let sent_at_clause = if status == "sent" {
        ", sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
    } else {
        ""
    };
    let query = format!("UPDATE reminders SET status = ?{sent_at_clause} WHERE id = ?");
    sqlx::query(&query).bind(status).bind(id).execute(pool).await?;
    Ok(())
}

async fn get_reminders_feed_impl(
    pool: &SqlitePool,
    today: &str,
) -> Result<RemindersFeed, sqlx::Error> {
    let todays = get_todays_collection_impl(pool, today).await?;
    let today_unpaid = todays
        .items
        .into_iter()
        .filter(|item| item.collected_amount < item.expected_amount)
        .collect();

    let overdue = get_due_overdue_impl(pool, today).await?;
    let missed_3_plus = overdue
        .accounts
        .iter()
        .filter(|a| a.days_overdue >= 3)
        .cloned()
        .collect::<Vec<_>>();
    let missed_7_plus = overdue
        .accounts
        .into_iter()
        .filter(|a| a.days_overdue >= 7)
        .collect();

    let nearing_completion = nearing_completion_impl(pool, 10).await?;

    let recently_completed = sqlx::query_as::<_, CompletedAccount>(
        "SELECT
            fa.id AS finance_account_id,
            fa.finance_code,
            c.name AS customer_name,
            c.phone AS customer_phone,
            (fa.principal_amount + fa.interest_amount) AS total_payable,
            fa.updated_at AS completed_at
         FROM finance_accounts fa
         JOIN customers c ON c.id = fa.customer_id
         WHERE fa.status = 'completed'
         ORDER BY fa.updated_at DESC
         LIMIT 10",
    )
    .fetch_all(pool)
    .await?;

    let manual_reminders = list_manual_reminders_impl(pool).await?;

    Ok(RemindersFeed {
        today_unpaid,
        missed_3_plus,
        missed_7_plus,
        nearing_completion,
        recently_completed,
        manual_reminders,
    })
}

#[tauri::command]
pub async fn get_reminders_feed(
    db: tauri::State<'_, crate::db::Db>,
    date: String,
) -> Result<RemindersFeed, String> {
    get_reminders_feed_impl(&db.get(), &date)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_manual_reminder(
    db: tauri::State<'_, crate::db::Db>,
    input: ManualReminderInput,
) -> Result<ManualReminder, String> {
    create_manual_reminder_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_manual_reminders(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<ManualReminder>, String> {
    list_manual_reminders_impl(&db.get())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mark_reminder_sent(db: tauri::State<'_, crate::db::Db>, id: i64) -> Result<(), String> {
    set_reminder_status_impl(&db.get(), id, "sent")
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn dismiss_reminder(db: tauri::State<'_, crate::db::Db>, id: i64) -> Result<(), String> {
    set_reminder_status_impl(&db.get(), id, "dismissed")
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
    use crate::payments::create_payment_impl;
    use crate::payments::PaymentInput;

    async fn setup() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn manual_reminder_round_trip() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;

        let created = create_manual_reminder_impl(
            &pool,
            &ManualReminderInput {
                customer_id,
                finance_account_id: None,
                message: "Please pay by Friday".to_string(),
                scheduled_for: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(created.status, "pending");
        assert_eq!(created.customer_name, "Faisal");

        set_reminder_status_impl(&pool, created.id, "sent")
            .await
            .unwrap();

        let list = list_manual_reminders_impl(&pool).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].status, "sent");
        assert!(list[0].sent_at.is_some());
    }

    #[tokio::test]
    async fn feed_buckets_reflect_real_data_across_categories() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Rathika").await;

        // Overdue backlog: daily account started 6 days ago, nothing paid.
        let overdue_account = create_test_finance_account(
            &pool, customer_id, 600, 0, "daily", 100, "2026-07-30",
        )
        .await;

        // Nearing completion: small account, almost fully paid.
        let near_customer = create_test_customer(&pool, "Faisal").await;
        let near_account =
            create_test_finance_account(&pool, near_customer, 300, 0, "daily", 100, "2026-08-05")
                .await;
        create_payment_impl(
            &pool,
            &PaymentInput {
                finance_account_id: near_account.id,
                payment_schedule_id: None,
                amount: 200,
                payment_type: "full".to_string(),
                payment_mode: "cash".to_string(),
                payment_date: "2026-08-05".to_string(),
                notes: None,
            },
        )
        .await
        .unwrap();

        // Completed: fully paid off.
        let done_customer = create_test_customer(&pool, "Jayalakshmi").await;
        let done_account =
            create_test_finance_account(&pool, done_customer, 100, 0, "daily", 100, "2026-08-05")
                .await;
        create_payment_impl(
            &pool,
            &PaymentInput {
                finance_account_id: done_account.id,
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

        create_manual_reminder_impl(
            &pool,
            &ManualReminderInput {
                customer_id,
                finance_account_id: Some(overdue_account.id),
                message: "manual note".to_string(),
                scheduled_for: None,
            },
        )
        .await
        .unwrap();

        let feed = get_reminders_feed_impl(&pool, "2026-08-05").await.unwrap();

        assert_eq!(feed.missed_3_plus.len(), 1);
        assert_eq!(feed.missed_3_plus[0].finance_account_id, overdue_account.id);
        assert_eq!(feed.missed_7_plus.len(), 0);

        assert_eq!(feed.nearing_completion.len(), 1);
        assert_eq!(feed.nearing_completion[0].finance_account_id, near_account.id);

        assert_eq!(feed.recently_completed.len(), 1);
        assert_eq!(feed.recently_completed[0].finance_account_id, done_account.id);

        assert_eq!(feed.manual_reminders.len(), 1);
    }

    #[tokio::test]
    async fn overdue_weekly_and_monthly_accounts_land_in_the_right_missed_bucket() {
        let pool = setup().await;

        // Weekly account, collection day (Monday) different from the start
        // date's own weekday (Tuesday) — 2 weeks overdue as of the check date.
        let weekly_customer = create_test_customer(&pool, "Rathika").await;
        let weekly_account = create_test_finance_account_with_schedule(
            &pool,
            weekly_customer,
            200,
            0,
            "weekly",
            Some(0),
            "2026-08-04",
            "2026-08-17",
        )
        .await;

        // Monthly account, collection day (1st) different from the start
        // date's own day (15th) — over 7 days overdue as of the check date.
        let monthly_customer = create_test_customer(&pool, "Faisal").await;
        let monthly_account = create_test_finance_account_with_schedule(
            &pool,
            monthly_customer,
            100,
            0,
            "monthly",
            Some(1),
            "2026-01-15",
            "2026-02-01",
        )
        .await;

        let feed = get_reminders_feed_impl(&pool, "2026-08-26").await.unwrap();

        let missed_3_plus_ids: Vec<i64> =
            feed.missed_3_plus.iter().map(|a| a.finance_account_id).collect();
        let missed_7_plus_ids: Vec<i64> =
            feed.missed_7_plus.iter().map(|a| a.finance_account_id).collect();

        // Both accounts are well past their (collection-day-anchored) due
        // dates, so both land in every bucket their days-overdue qualifies for.
        assert!(missed_3_plus_ids.contains(&weekly_account.id));
        assert!(missed_3_plus_ids.contains(&monthly_account.id));
        assert!(missed_7_plus_ids.contains(&monthly_account.id));
    }
}
