use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

#[derive(Serialize, sqlx::FromRow)]
pub struct CustomerReference {
    pub id: i64,
    pub customer_id: i64,
    pub name: String,
    pub relation: Option<String>,
    pub phone: Option<String>,
    pub address: Option<String>,
    pub created_at: String,
}

#[derive(Deserialize)]
pub struct CustomerReferenceInput {
    pub customer_id: i64,
    pub name: String,
    pub relation: Option<String>,
    pub phone: Option<String>,
    pub address: Option<String>,
}

async fn list_customer_references_impl(
    pool: &SqlitePool,
    customer_id: i64,
) -> Result<Vec<CustomerReference>, sqlx::Error> {
    sqlx::query_as::<_, CustomerReference>(
        "SELECT * FROM customer_references WHERE customer_id = ? ORDER BY id",
    )
    .bind(customer_id)
    .fetch_all(pool)
    .await
}

async fn add_customer_reference_impl(
    pool: &SqlitePool,
    input: &CustomerReferenceInput,
) -> Result<CustomerReference, sqlx::Error> {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO customer_references (customer_id, name, relation, phone, address)
         VALUES (?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(input.customer_id)
    .bind(&input.name)
    .bind(&input.relation)
    .bind(&input.phone)
    .bind(&input.address)
    .fetch_one(pool)
    .await?;

    sqlx::query_as::<_, CustomerReference>("SELECT * FROM customer_references WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
}

async fn update_customer_reference_impl(
    pool: &SqlitePool,
    id: i64,
    input: &CustomerReferenceInput,
) -> Result<CustomerReference, sqlx::Error> {
    sqlx::query(
        "UPDATE customer_references SET name = ?, relation = ?, phone = ?, address = ? WHERE id = ?",
    )
    .bind(&input.name)
    .bind(&input.relation)
    .bind(&input.phone)
    .bind(&input.address)
    .bind(id)
    .execute(pool)
    .await?;

    sqlx::query_as::<_, CustomerReference>("SELECT * FROM customer_references WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
}

async fn delete_customer_reference_impl(pool: &SqlitePool, id: i64) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM customer_references WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn list_customer_references(
    db: tauri::State<'_, crate::db::Db>,
    customer_id: i64,
) -> Result<Vec<CustomerReference>, String> {
    list_customer_references_impl(&db.get(), customer_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_customer_reference(
    db: tauri::State<'_, crate::db::Db>,
    input: CustomerReferenceInput,
) -> Result<CustomerReference, String> {
    add_customer_reference_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_customer_reference(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
    input: CustomerReferenceInput,
) -> Result<CustomerReference, String> {
    update_customer_reference_impl(&db.get(), id, &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_customer_reference(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<(), String> {
    delete_customer_reference_impl(&db.get(), id)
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

    #[tokio::test]
    async fn add_update_delete_round_trip() {
        let pool = setup().await;
        let customer_id = create_test_customer(&pool, "Faisal").await;

        let created = add_customer_reference_impl(
            &pool,
            &CustomerReferenceInput {
                customer_id,
                name: "Rathika".to_string(),
                relation: Some("Sister".to_string()),
                phone: Some("9999999999".to_string()),
                address: None,
            },
        )
        .await
        .unwrap();

        let list = list_customer_references_impl(&pool, customer_id)
            .await
            .unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "Rathika");

        let updated = update_customer_reference_impl(
            &pool,
            created.id,
            &CustomerReferenceInput {
                customer_id,
                name: "Rathika Devi".to_string(),
                relation: Some("Sister".to_string()),
                phone: None,
                address: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.name, "Rathika Devi");
        assert_eq!(updated.phone, None);

        delete_customer_reference_impl(&pool, created.id)
            .await
            .unwrap();
        let list_after = list_customer_references_impl(&pool, customer_id)
            .await
            .unwrap();
        assert_eq!(list_after.len(), 0);
    }
}
