use std::path::Path;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;

/// The managed database handle. Holds the *current user's* pool behind a
/// lock so switching users can swap it in place, without restarting the
/// app. Commands call `get()` — a cheap clone of the pool's inner Arc —
/// and the guard is released before any `await`, so in-flight queries on a
/// just-swapped-out pool simply finish against the old database.
pub struct Db(std::sync::RwLock<SqlitePool>);

impl Db {
    pub fn new(pool: SqlitePool) -> Self {
        Db(std::sync::RwLock::new(pool))
    }

    pub fn get(&self) -> SqlitePool {
        self.0.read().expect("db lock poisoned").clone()
    }

    /// Swaps in a new pool, returning the old one so the caller can close
    /// it gracefully once the swap is visible.
    pub fn replace(&self, new_pool: SqlitePool) -> SqlitePool {
        std::mem::replace(&mut *self.0.write().expect("db lock poisoned"), new_pool)
    }
}

/// Opens (creating if missing) and migrates the database at `db_path`.
/// Which file that is comes from the active profile — see `profiles.rs`.
pub async fn init_pool_at(db_path: &Path) -> Result<SqlitePool, String> {
    // Migrations run on their own connection with foreign key enforcement
    // off. `PRAGMA foreign_keys` is a no-op inside a transaction, and sqlx
    // wraps each migration file in one — so a migration that rebuilds a
    // table other tables reference (the only way SQLite supports dropping a
    // NOT NULL constraint) needs enforcement disabled from connection-open
    // time, before that transaction starts, or DROP TABLE fails against a
    // database that already has real child rows.
    let migration_options = SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .foreign_keys(false);
    let migration_pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(migration_options)
        .await
        .map_err(|e| format!("could not connect to database at {db_path:?}: {e}"))?;
    sqlx::migrate!("./migrations")
        .run(&migration_pool)
        .await
        .map_err(|e| format!("could not run database migrations: {e}"))?;
    migration_pool.close().await;

    let options = SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .foreign_keys(true);

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await
        .map_err(|e| format!("could not connect to database at {db_path:?}: {e}"))?;

    Ok(pool)
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqliteConnectOptions;
    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::SqlitePool;

    /// Regression test for a real bug: `sqlite::memory:` pools (used by
    /// every other test module's `setup()`) never turn on foreign key
    /// enforcement, so a migration that rebuilds a table other tables
    /// reference — needed to drop `customers.phone`'s NOT NULL constraint,
    /// since SQLite has no ALTER COLUMN — looked fine in every other test
    /// but broke real installs with actual data: `DROP TABLE customers` hit
    /// a live FOREIGN KEY constraint violation once a finance account
    /// already referenced it. Reproduces that exact sequence — migrations
    /// before the phone-optional one already applied, real data already on
    /// disk, foreign keys already enforced — then applies the phone-optional
    /// migration the same way `init_pool` does, on its own connection with
    /// enforcement off from connect time.
    #[tokio::test]
    async fn migrations_survive_foreign_keys_enabled_with_existing_data() {
        use sqlx::migrate::Migrate;

        let db_path = std::env::temp_dir().join(format!(
            "velan-finance-migration-test-{}-{}.sqlite3",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _cleanup = TempDbFile(db_path.clone());

        let migrator = sqlx::migrate!("./migrations");

        // Simulate an existing install: everything up to (but not
        // including) the phone-optional migration already applied, via a
        // connection with foreign keys already enforced, with real data on
        // disk already referencing `customers`.
        let setup_pool = SqlitePoolOptions::new()
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&db_path)
                    .create_if_missing(true)
                    .foreign_keys(true),
            )
            .await
            .unwrap();
        {
            let mut conn = setup_pool.acquire().await.unwrap();
            conn.ensure_migrations_table().await.unwrap();
            for migration in migrator.iter().filter(|m| m.version < 4) {
                conn.apply(migration).await.unwrap();
            }
        }
        sqlx::query(
            "INSERT INTO customers (customer_code, name, phone) VALUES ('CUST-000001', 'Test Customer', '9999999999')",
        )
        .execute(&setup_pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO finance_accounts (finance_code, customer_id, principal_amount, interest_amount, collection_frequency, installment_amount, start_date)
             VALUES ('FIN-00001', 1, 1000000, 0, 'daily', 100000, '2026-08-05')",
        )
        .execute(&setup_pool)
        .await
        .unwrap();
        setup_pool.close().await;

        // The migration runner's own dedicated connection, exactly as
        // `init_pool` opens it: foreign keys off from connect time, so the
        // table rebuild can actually drop the NOT NULL constraint.
        let migration_pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&db_path)
                    .foreign_keys(false),
            )
            .await
            .unwrap();
        migrator.run(&migration_pool).await.unwrap();
        migration_pool.close().await;

        let pool = SqlitePoolOptions::new()
            .connect_with(SqliteConnectOptions::new().filename(&db_path).foreign_keys(true))
            .await
            .unwrap();

        let phone: Option<String> = sqlx::query_scalar("SELECT phone FROM customers WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(phone, Some("9999999999".to_string()));

        let finance_account_still_linked: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM finance_accounts WHERE customer_id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(finance_account_still_linked, 1);

        sqlx::query(
            "INSERT INTO customers (customer_code, name, phone) VALUES ('CUST-000002', 'No Phone Customer', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();
    }

    struct TempDbFile(std::path::PathBuf);

    impl Drop for TempDbFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
            let _ = std::fs::remove_file(self.0.with_extension("sqlite3-journal"));
        }
    }

    #[tokio::test]
    async fn migrations_apply_cleanly_and_balances_view_works() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();

        sqlx::query(
            "INSERT INTO customers (customer_code, name, phone) VALUES ('CUST-000001', 'Test Customer', '9999999999')",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO finance_accounts (finance_code, customer_id, principal_amount, interest_amount, collection_frequency, installment_amount, start_date)
             VALUES ('FIN-00001', 1, 1000000, 100000, 'daily', 10000, '2026-08-05')",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO payments (payment_code, finance_account_id, amount, payment_type, payment_mode, payment_date)
             VALUES ('PAY-000001', 1, 10000, 'full', 'cash', '2026-08-05')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let (outstanding,): (i64,) = sqlx::query_as(
            "SELECT outstanding_balance FROM finance_account_balances WHERE finance_account_id = 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        // principal 1,000,000 - collected 10,000 (interest excluded)
        assert_eq!(outstanding, 990_000);
    }
}
