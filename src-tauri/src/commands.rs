use serde::Serialize;

#[derive(Serialize)]
pub struct DbHealth {
    sqlite_version: String,
    customers_count: i64,
    finance_accounts_count: i64,
    payments_count: i64,
}

#[tauri::command]
pub async fn db_health_check(db: tauri::State<'_, crate::db::Db>) -> Result<DbHealth, String> {
    let pool = &db.get();

    let (sqlite_version,): (String,) = sqlx::query_as("SELECT sqlite_version()")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let (customers_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM customers")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let (finance_accounts_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM finance_accounts")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let (payments_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM payments")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(DbHealth {
        sqlite_version,
        customers_count,
        finance_accounts_count,
        payments_count,
    })
}
