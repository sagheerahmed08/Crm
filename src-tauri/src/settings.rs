use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

const COMPANY_NAME_KEY: &str = "company_name";
const COMPANY_ADDRESS_KEY: &str = "company_address";
const COMPANY_PHONE_KEY: &str = "company_phone";
const COMPANY_LOGO_KEY: &str = "company_logo_path";
const BACKUP_FOLDER_KEY: &str = "backup_folder";
const AUTO_BACKUP_ENABLED_KEY: &str = "auto_backup_enabled";
const AUTO_BACKUP_INTERVAL_DAYS_KEY: &str = "auto_backup_interval_days";
const LAST_BACKUP_AT_KEY: &str = "last_backup_at";

#[derive(Serialize, Deserialize, Default)]
pub struct CompanySettings {
    pub company_name: Option<String>,
    pub company_address: Option<String>,
    pub company_phone: Option<String>,
    pub company_logo_path: Option<String>,
}

async fn get_setting_impl(pool: &SqlitePool, key: &str) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
}

async fn upsert_or_clear_setting(
    pool: &SqlitePool,
    key: &str,
    value: &Option<String>,
) -> Result<(), sqlx::Error> {
    match value {
        Some(v) => {
            sqlx::query(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            )
            .bind(key)
            .bind(v)
            .execute(pool)
            .await?;
        }
        None => {
            sqlx::query("DELETE FROM settings WHERE key = ?")
                .bind(key)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}

pub(crate) async fn get_company_settings_impl(
    pool: &SqlitePool,
) -> Result<CompanySettings, sqlx::Error> {
    Ok(CompanySettings {
        company_name: get_setting_impl(pool, COMPANY_NAME_KEY).await?,
        company_address: get_setting_impl(pool, COMPANY_ADDRESS_KEY).await?,
        company_phone: get_setting_impl(pool, COMPANY_PHONE_KEY).await?,
        company_logo_path: get_setting_impl(pool, COMPANY_LOGO_KEY).await?,
    })
}

async fn update_company_settings_impl(
    pool: &SqlitePool,
    input: &CompanySettings,
) -> Result<CompanySettings, sqlx::Error> {
    upsert_or_clear_setting(pool, COMPANY_NAME_KEY, &input.company_name).await?;
    upsert_or_clear_setting(pool, COMPANY_ADDRESS_KEY, &input.company_address).await?;
    upsert_or_clear_setting(pool, COMPANY_PHONE_KEY, &input.company_phone).await?;
    get_company_settings_impl(pool).await
}

#[derive(Serialize, Default)]
pub struct BackupSettings {
    pub backup_folder: Option<String>,
    pub auto_backup_enabled: bool,
    pub auto_backup_interval_days: i64,
    pub last_backup_at: Option<String>,
}

#[derive(Deserialize)]
pub struct BackupSettingsInput {
    pub backup_folder: Option<String>,
    pub auto_backup_enabled: bool,
    pub auto_backup_interval_days: i64,
}

pub(crate) async fn get_backup_settings_impl(
    pool: &SqlitePool,
) -> Result<BackupSettings, sqlx::Error> {
    let backup_folder = get_setting_impl(pool, BACKUP_FOLDER_KEY).await?;
    let auto_backup_enabled = get_setting_impl(pool, AUTO_BACKUP_ENABLED_KEY)
        .await?
        .map(|v| v == "true")
        .unwrap_or(false);
    let auto_backup_interval_days = get_setting_impl(pool, AUTO_BACKUP_INTERVAL_DAYS_KEY)
        .await?
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(7);
    let last_backup_at = get_setting_impl(pool, LAST_BACKUP_AT_KEY).await?;

    Ok(BackupSettings {
        backup_folder,
        auto_backup_enabled,
        auto_backup_interval_days,
        last_backup_at,
    })
}

async fn update_backup_settings_impl(
    pool: &SqlitePool,
    input: &BackupSettingsInput,
) -> Result<BackupSettings, sqlx::Error> {
    upsert_or_clear_setting(pool, BACKUP_FOLDER_KEY, &input.backup_folder).await?;
    upsert_or_clear_setting(
        pool,
        AUTO_BACKUP_ENABLED_KEY,
        &Some(input.auto_backup_enabled.to_string()),
    )
    .await?;
    upsert_or_clear_setting(
        pool,
        AUTO_BACKUP_INTERVAL_DAYS_KEY,
        &Some(input.auto_backup_interval_days.to_string()),
    )
    .await?;
    get_backup_settings_impl(pool).await
}

/// Backs up the live database to `folder` via SQLite's `VACUUM INTO`, which
/// produces a single consistent, compacted snapshot file regardless of
/// journal mode — safer than copying the raw file, which can miss
/// not-yet-checkpointed WAL data. Returns the backup file's full path.
pub(crate) async fn run_backup_impl(
    pool: &SqlitePool,
    folder: &str,
    file_tag: Option<&str>,
) -> Result<String, sqlx::Error> {
    // `file_tag` distinguishes backups when several users back up into the
    // same folder: None for the default user (the original filename format,
    // unchanged), the profile id for everyone else.
    let filename = format!(
        "velan-finance-backup-{}{}.sqlite3",
        file_tag.map(|t| format!("{t}-")).unwrap_or_default(),
        chrono::Utc::now().format("%Y%m%d-%H%M%S")
    );
    let dest = std::path::Path::new(folder).join(&filename);
    let dest_str = dest.to_string_lossy().to_string();

    // `VACUUM INTO` does not reliably accept a bound parameter for the
    // filename across sqlite versions/drivers, so the path is inlined as an
    // escaped string literal instead (single quotes doubled per SQL syntax).
    let escaped = dest_str.replace('\'', "''");
    sqlx::query(&format!("VACUUM INTO '{escaped}'"))
        .execute(pool)
        .await?;

    let now = chrono::Utc::now().to_rfc3339();
    upsert_or_clear_setting(pool, LAST_BACKUP_AT_KEY, &Some(now)).await?;

    Ok(dest_str)
}

/// Called once on app startup. Silently does nothing if backups aren't
/// enabled, no folder is configured, or the backup itself fails (e.g. a
/// removable drive isn't plugged in) — a backup problem must never block the
/// app from launching.
pub(crate) async fn maybe_run_scheduled_backup(pool: &SqlitePool, file_tag: Option<&str>) {
    let settings = match get_backup_settings_impl(pool).await {
        Ok(s) => s,
        Err(_) => return,
    };

    if !settings.auto_backup_enabled {
        return;
    }
    let Some(folder) = settings.backup_folder else {
        return;
    };

    let due = match settings
        .last_backup_at
        .as_deref()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
    {
        None => true,
        Some(last) => {
            let elapsed = chrono::Utc::now().signed_duration_since(last.with_timezone(&chrono::Utc));
            elapsed.num_days() >= settings.auto_backup_interval_days
        }
    };

    if due {
        let _ = run_backup_impl(pool, &folder, file_tag).await;
    }
}

#[tauri::command]
pub async fn get_company_settings(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<CompanySettings, String> {
    get_company_settings_impl(&db.get())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_company_settings(
    db: tauri::State<'_, crate::db::Db>,
    input: CompanySettings,
) -> Result<CompanySettings, String> {
    update_company_settings_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_backup_settings(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<BackupSettings, String> {
    get_backup_settings_impl(&db.get())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_backup_settings(
    db: tauri::State<'_, crate::db::Db>,
    input: BackupSettingsInput,
) -> Result<BackupSettings, String> {
    update_backup_settings_impl(&db.get(), &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backup_now(
    db: tauri::State<'_, crate::db::Db>,
    profile_state: tauri::State<'_, crate::profiles::ProfileState>,
) -> Result<String, String> {
    let settings = get_backup_settings_impl(&db.get())
        .await
        .map_err(|e| e.to_string())?;
    let folder = settings
        .backup_folder
        .ok_or_else(|| "Choose a backup folder first".to_string())?;
    let file_tag = crate::profiles::backup_file_tag(&profile_state.get());
    run_backup_impl(&db.get(), &folder, file_tag.as_deref())
        .await
        .map_err(|e| e.to_string())
}

/// Every table cleared by a full data reset, children before parents so the
/// deletes never trip a foreign key constraint regardless of enforcement.
/// `_sqlx_migrations` is deliberately not in this list — wiping it would
/// make the migrator think every migration needs to run again.
const RESET_TABLES_CHILD_FIRST: [&str; 10] = [
    "receipts",
    "payments",
    "payment_schedule",
    "reminders",
    "documents",
    "customer_references",
    "finance_accounts",
    "customers",
    "settings",
    "audit_logs",
];

/// Wipes every row of business data back to a fresh-install state — a
/// "format the database" reset. Deliberately does not touch files already
/// saved to disk (photos, documents, backups); only what's tracked in the
/// database itself.
pub(crate) async fn reset_all_data_impl(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;

    for table in RESET_TABLES_CHILD_FIRST {
        sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&mut *tx)
            .await?;
    }
    // Restarts AUTOINCREMENT counters so new records start again from id 1.
    sqlx::query("DELETE FROM sqlite_sequence")
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    // VACUUM reclaims the now-empty space and can't run inside a transaction.
    sqlx::query("VACUUM").execute(pool).await?;

    Ok(())
}

#[tauri::command]
pub async fn reset_all_data(db: tauri::State<'_, crate::db::Db>) -> Result<(), String> {
    reset_all_data_impl(&db.get())
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn upsert_then_clear_round_trip() {
        let pool = setup().await;

        let empty = get_company_settings_impl(&pool).await.unwrap();
        assert_eq!(empty.company_name, None);

        let saved = update_company_settings_impl(
            &pool,
            &CompanySettings {
                company_name: Some("Velan Finance".to_string()),
                company_address: Some("Chennai".to_string()),
                company_phone: Some("9999999999".to_string()),
                company_logo_path: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(saved.company_name, Some("Velan Finance".to_string()));
        assert_eq!(saved.company_address, Some("Chennai".to_string()));

        let updated = update_company_settings_impl(
            &pool,
            &CompanySettings {
                company_name: Some("Velan Finance".to_string()),
                company_address: None,
                company_phone: Some("8888888888".to_string()),
                company_logo_path: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.company_address, None);
        assert_eq!(updated.company_phone, Some("8888888888".to_string()));
    }

    /// A real file-backed database, unlike `setup()`'s `:memory:` pool —
    /// `VACUUM INTO` needs this because a `:memory:` pool hands out
    /// independent, unshared in-memory databases per pooled connection, so a
    /// backup run on a different connection than the one holding the schema
    /// silently backs up nothing. Production always uses a real file (see
    /// `db.rs`), so this matches reality; only the test harness needs it.
    async fn setup_file_backed(label: &str) -> (SqlitePool, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "velan-backup-test-{label}-{}",
            std::process::id()
        ));
        let source_dir = root.join("source");
        let backup_dir = root.join("backups");
        std::fs::create_dir_all(&source_dir).unwrap();
        std::fs::create_dir_all(&backup_dir).unwrap();

        let db_path = source_dir.join("source.sqlite3");
        let pool = sqlx::SqlitePool::connect(&format!(
            "sqlite://{}?mode=rwc",
            db_path.to_string_lossy().replace('\\', "/")
        ))
        .await
        .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        (pool, backup_dir)
    }

    #[tokio::test]
    async fn backup_now_writes_a_file_and_records_last_backup_at() {
        let (pool, dir) = setup_file_backed("now").await;
        let folder = dir.to_string_lossy().to_string();

        update_backup_settings_impl(
            &pool,
            &BackupSettingsInput {
                backup_folder: Some(folder.clone()),
                auto_backup_enabled: false,
                auto_backup_interval_days: 7,
            },
        )
        .await
        .unwrap();

        let backup_path = run_backup_impl(&pool, &folder, None).await.unwrap();
        assert!(std::path::Path::new(&backup_path).exists());

        // A non-default user's tag lands in the filename, so two users
        // backing up into the same folder stay tellable apart.
        let tagged_path = run_backup_impl(&pool, &folder, Some("user-2")).await.unwrap();
        assert!(std::path::Path::new(&tagged_path)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("velan-finance-backup-user-2-"));

        let settings = get_backup_settings_impl(&pool).await.unwrap();
        assert!(settings.last_backup_at.is_some());

        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }

    #[tokio::test]
    async fn scheduled_backup_skips_when_disabled_or_not_due() {
        let (pool, dir) = setup_file_backed("scheduled").await;
        let folder = dir.to_string_lossy().to_string();

        // Disabled: nothing happens even with a folder configured.
        update_backup_settings_impl(
            &pool,
            &BackupSettingsInput {
                backup_folder: Some(folder.clone()),
                auto_backup_enabled: false,
                auto_backup_interval_days: 7,
            },
        )
        .await
        .unwrap();
        maybe_run_scheduled_backup(&pool, None).await;
        assert!(std::fs::read_dir(&dir).unwrap().next().is_none());

        // Enabled, never backed up before: runs immediately.
        update_backup_settings_impl(
            &pool,
            &BackupSettingsInput {
                backup_folder: Some(folder.clone()),
                auto_backup_enabled: true,
                auto_backup_interval_days: 7,
            },
        )
        .await
        .unwrap();
        maybe_run_scheduled_backup(&pool, None).await;
        let after_first_run = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(after_first_run, 1);

        // Enabled, but just backed up: not due again yet, so no new file.
        maybe_run_scheduled_backup(&pool, None).await;
        let after_second_call = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(after_second_call, 1);

        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }

    #[tokio::test]
    async fn reset_all_data_wipes_every_table_and_restarts_autoincrement() {
        use crate::customers::tests_support::create_test_customer;
        use crate::finance::tests_support::create_test_finance_account;

        let (pool, dir) = setup_file_backed("reset").await;

        let customer_id = create_test_customer(&pool, "Faisal").await;
        let account =
            create_test_finance_account(&pool, customer_id, 1_000, 0, "daily", 100, "2026-08-05")
                .await;
        sqlx::query(
            "INSERT INTO payments (payment_code, finance_account_id, amount, payment_type, payment_mode, payment_date)
             VALUES ('PAY-000001', ?, 100, 'full', 'cash', '2026-08-05')",
        )
        .bind(account.id)
        .execute(&pool)
        .await
        .unwrap();
        update_company_settings_impl(
            &pool,
            &CompanySettings {
                company_name: Some("Velan Finance".to_string()),
                company_address: None,
                company_phone: None,
                company_logo_path: None,
            },
        )
        .await
        .unwrap();

        reset_all_data_impl(&pool).await.unwrap();

        for table in [
            "customers",
            "finance_accounts",
            "payment_schedule",
            "payments",
            "receipts",
            "settings",
        ] {
            let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(count, 0, "expected {table} to be empty after reset");
        }

        // Migrations themselves must survive — the migrator shouldn't think
        // it needs to re-run everything on next launch.
        let migration_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(migration_count > 0);

        // Autoincrement restarts from 1 for a fresh-install feel.
        let new_customer_id = create_test_customer(&pool, "Rathika").await;
        assert_eq!(new_customer_id, 1);

        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }
}
