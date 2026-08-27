use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

#[derive(Serialize, sqlx::FromRow)]
pub struct Customer {
    pub id: i64,
    pub customer_code: String,
    pub name: String,
    pub phone: Option<String>,
    pub whatsapp_phone: Option<String>,
    pub alternate_phone: Option<String>,
    pub address: Option<String>,
    pub occupation: Option<String>,
    pub photo_path: Option<String>,
    pub notes: Option<String>,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// Carries every editable customer field, not just the ones the table
/// shows, so a CSV export can round-trip back through the import wizard.
#[derive(Serialize, sqlx::FromRow)]
pub struct CustomerListItem {
    pub id: i64,
    pub customer_code: String,
    pub name: String,
    pub phone: Option<String>,
    pub whatsapp_phone: Option<String>,
    pub alternate_phone: Option<String>,
    pub address: Option<String>,
    pub occupation: Option<String>,
    pub notes: Option<String>,
    pub is_active: bool,
    pub active_finance_count: i64,
    pub total_outstanding: i64,
}

#[derive(Deserialize)]
pub struct CustomerInput {
    pub name: String,
    pub phone: Option<String>,
    pub whatsapp_phone: Option<String>,
    pub alternate_phone: Option<String>,
    pub address: Option<String>,
    pub occupation: Option<String>,
    pub notes: Option<String>,
}

async fn list_customers_impl(pool: &SqlitePool) -> Result<Vec<CustomerListItem>, sqlx::Error> {
    sqlx::query_as::<_, CustomerListItem>(
        "SELECT
            c.id,
            c.customer_code,
            c.name,
            c.phone,
            c.whatsapp_phone,
            c.alternate_phone,
            c.address,
            c.occupation,
            c.notes,
            c.is_active,
            COUNT(DISTINCT CASE WHEN fa.status = 'active' THEN fa.id END) AS active_finance_count,
            CAST(COALESCE(SUM(fab.outstanding_balance), 0) AS INTEGER) AS total_outstanding
         FROM customers c
         LEFT JOIN finance_accounts fa ON fa.customer_id = c.id
         LEFT JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         WHERE c.is_deleted = 0
         GROUP BY c.id
         ORDER BY c.name",
    )
    .fetch_all(pool)
    .await
}

async fn list_deleted_customers_impl(
    pool: &SqlitePool,
) -> Result<Vec<CustomerListItem>, sqlx::Error> {
    sqlx::query_as::<_, CustomerListItem>(
        "SELECT
            c.id,
            c.customer_code,
            c.name,
            c.phone,
            c.whatsapp_phone,
            c.alternate_phone,
            c.address,
            c.occupation,
            c.notes,
            c.is_active,
            COUNT(DISTINCT CASE WHEN fa.status = 'active' THEN fa.id END) AS active_finance_count,
            CAST(COALESCE(SUM(fab.outstanding_balance), 0) AS INTEGER) AS total_outstanding
         FROM customers c
         LEFT JOIN finance_accounts fa ON fa.customer_id = c.id
         LEFT JOIN finance_account_balances fab ON fab.finance_account_id = fa.id
         WHERE c.is_deleted = 1
         GROUP BY c.id
         ORDER BY c.name",
    )
    .fetch_all(pool)
    .await
}

async fn restore_customer_impl(pool: &SqlitePool, id: i64) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE customers SET is_deleted = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    )
    .bind(id)
    .execute(pool)
    .await?;

    Ok(())
}

/// True when the customer has a finance account, reference, document, or
/// reminder anywhere else in the database — those records are never
/// removed by deleting the customer, so their data would otherwise be left
/// dangling with no owner.
async fn has_related_records(pool: &SqlitePool, id: i64) -> Result<bool, sqlx::Error> {
    const TABLES: [&str; 4] = [
        "finance_accounts",
        "customer_references",
        "documents",
        "reminders",
    ];

    for table in TABLES {
        let count: i64 =
            sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table} WHERE customer_id = ?"))
                .bind(id)
                .fetch_one(pool)
                .await?;
        if count > 0 {
            return Ok(true);
        }
    }

    Ok(false)
}

/// A customer with finance accounts, references, documents, or reminders on
/// file is hidden from the directory rather than deleted — that related data
/// stays intact and reachable from Finance/Payments/Receipts, it just isn't
/// listed as a customer anymore. A customer with nothing else referencing
/// them is hard-deleted, same as always.
async fn delete_customer_impl(pool: &SqlitePool, id: i64) -> Result<(), String> {
    let has_related = has_related_records(pool, id)
        .await
        .map_err(|e| e.to_string())?;

    if has_related {
        sqlx::query(
            "UPDATE customers SET is_deleted = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        )
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    } else {
        sqlx::query("DELETE FROM customers WHERE id = ?")
            .bind(id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

async fn get_customer_impl(pool: &SqlitePool, id: i64) -> Result<Customer, sqlx::Error> {
    sqlx::query_as::<_, Customer>("SELECT * FROM customers WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
}

async fn create_customer_impl(
    pool: &SqlitePool,
    input: &CustomerInput,
) -> Result<Customer, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO customers (customer_code, name, phone, whatsapp_phone, alternate_phone, address, occupation, notes)
         VALUES ('', ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(&input.name)
    .bind(&input.phone)
    .bind(&input.whatsapp_phone)
    .bind(&input.alternate_phone)
    .bind(&input.address)
    .bind(&input.occupation)
    .bind(&input.notes)
    .fetch_one(&mut *tx)
    .await?;

    let customer_code = format!("CUST-{id:06}");

    sqlx::query("UPDATE customers SET customer_code = ? WHERE id = ?")
        .bind(&customer_code)
        .bind(id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    get_customer_impl(pool, id).await
}

async fn update_customer_impl(
    pool: &SqlitePool,
    id: i64,
    input: &CustomerInput,
) -> Result<Customer, sqlx::Error> {
    sqlx::query(
        "UPDATE customers SET
            name = ?, phone = ?, whatsapp_phone = ?, alternate_phone = ?,
            address = ?, occupation = ?, notes = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?",
    )
    .bind(&input.name)
    .bind(&input.phone)
    .bind(&input.whatsapp_phone)
    .bind(&input.alternate_phone)
    .bind(&input.address)
    .bind(&input.occupation)
    .bind(&input.notes)
    .bind(id)
    .execute(pool)
    .await?;

    get_customer_impl(pool, id).await
}

async fn set_customer_active_impl(
    pool: &SqlitePool,
    id: i64,
    is_active: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE customers SET is_active = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    )
    .bind(is_active)
    .bind(id)
    .execute(pool)
    .await?;

    Ok(())
}

#[tauri::command]
pub async fn list_customers(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<CustomerListItem>, String> {
    list_customers_impl(&db.get())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_deleted_customers(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<CustomerListItem>, String> {
    list_deleted_customers_impl(&db.get())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restore_customer(db: tauri::State<'_, crate::db::Db>, id: i64) -> Result<(), String> {
    restore_customer_impl(&db.get(), id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_customer(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<Customer, String> {
    get_customer_impl(&db.get(), id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_customer(
    db: tauri::State<'_, crate::db::Db>,
    input: CustomerInput,
) -> Result<Customer, String> {
    create_customer_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_customer(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
    input: CustomerInput,
) -> Result<Customer, String> {
    update_customer_impl(&db.get(), id, &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_customer_active(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
    is_active: bool,
) -> Result<(), String> {
    set_customer_active_impl(&db.get(), id, is_active)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_customer(db: tauri::State<'_, crate::db::Db>, id: i64) -> Result<(), String> {
    delete_customer_impl(&db.get(), id).await
}

#[cfg(test)]
pub mod tests_support {
    use super::*;

    pub async fn create_test_customer(pool: &SqlitePool, name: &str) -> i64 {
        let input = CustomerInput {
            name: name.to_string(),
            phone: Some("9999999999".to_string()),
            whatsapp_phone: None,
            alternate_phone: None,
            address: None,
            occupation: None,
            notes: None,
        };
        create_customer_impl(pool, &input).await.unwrap().id
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    fn sample_input(name: &str) -> CustomerInput {
        CustomerInput {
            name: name.to_string(),
            phone: Some("9999999999".to_string()),
            whatsapp_phone: None,
            alternate_phone: None,
            address: Some("Test address".to_string()),
            occupation: None,
            notes: None,
        }
    }

    #[tokio::test]
    async fn create_list_update_round_trip() {
        let pool = setup().await;

        let created = create_customer_impl(&pool, &sample_input("Faisal"))
            .await
            .unwrap();
        assert_eq!(created.customer_code, "CUST-000001");
        assert_eq!(created.name, "Faisal");
        assert!(created.is_active);

        let list = list_customers_impl(&pool).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].active_finance_count, 0);
        assert_eq!(list[0].total_outstanding, 0);

        let mut updated_input = sample_input("Faisal Rahman");
        updated_input.alternate_phone = Some("8888888888".to_string());
        let updated = update_customer_impl(&pool, created.id, &updated_input)
            .await
            .unwrap();
        assert_eq!(updated.name, "Faisal Rahman");
        assert_eq!(updated.alternate_phone, Some("8888888888".to_string()));

        set_customer_active_impl(&pool, created.id, false)
            .await
            .unwrap();
        let fetched = get_customer_impl(&pool, created.id).await.unwrap();
        assert!(!fetched.is_active);
    }

    #[tokio::test]
    async fn phone_is_optional() {
        let pool = setup().await;

        let mut input = sample_input("Faisal");
        input.phone = None;
        let created = create_customer_impl(&pool, &input).await.unwrap();
        assert_eq!(created.phone, None);

        let list = list_customers_impl(&pool).await.unwrap();
        assert_eq!(list[0].phone, None);
    }

    #[tokio::test]
    async fn deletes_a_standalone_customer_with_no_related_records() {
        let pool = setup().await;
        let created = create_customer_impl(&pool, &sample_input("Faisal"))
            .await
            .unwrap();

        delete_customer_impl(&pool, created.id).await.unwrap();

        assert!(get_customer_impl(&pool, created.id).await.is_err());
    }

    #[tokio::test]
    async fn hides_a_customer_with_a_finance_account_instead_of_deleting() {
        use crate::finance::tests_support::create_test_finance_account;

        let pool = setup().await;
        let created = create_customer_impl(&pool, &sample_input("Faisal"))
            .await
            .unwrap();
        create_test_finance_account(&pool, created.id, 10_000, 0, "daily", 100, "2026-08-05")
            .await;

        delete_customer_impl(&pool, created.id).await.unwrap();

        // The row — and their finance account — is still there...
        assert!(get_customer_impl(&pool, created.id).await.is_ok());
        let finance_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM finance_accounts WHERE customer_id = ?",
        )
        .bind(created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(finance_count, 1);

        // ...but no longer shows up in the customer directory.
        let list = list_customers_impl(&pool).await.unwrap();
        assert!(list.is_empty());
    }

    #[tokio::test]
    async fn restoring_a_hidden_customer_lists_them_again() {
        use crate::finance::tests_support::create_test_finance_account;

        let pool = setup().await;
        let created = create_customer_impl(&pool, &sample_input("Faisal"))
            .await
            .unwrap();
        create_test_finance_account(&pool, created.id, 10_000, 0, "daily", 100, "2026-08-05")
            .await;
        delete_customer_impl(&pool, created.id).await.unwrap();

        let deleted = list_deleted_customers_impl(&pool).await.unwrap();
        assert_eq!(deleted.len(), 1);
        assert_eq!(deleted[0].id, created.id);
        assert!(list_customers_impl(&pool).await.unwrap().is_empty());

        restore_customer_impl(&pool, created.id).await.unwrap();

        assert!(list_deleted_customers_impl(&pool).await.unwrap().is_empty());
        let restored = list_customers_impl(&pool).await.unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].id, created.id);
    }
}
