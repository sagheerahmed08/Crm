use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};

#[derive(Serialize, sqlx::FromRow)]
pub struct Document {
    pub id: i64,
    pub customer_id: i64,
    pub doc_type: String,
    pub file_path: String,
    pub notes: Option<String>,
    pub created_at: String,
}

/// Subdirectory of the *active profile's* data root — for the default
/// profile that is the app data dir itself (the original storage layout,
/// unchanged), for any other user it's their own `profiles/<id>/` folder,
/// so users never mix uploaded files.
fn app_data_subdir(app: &AppHandle, sub: &str) -> Result<PathBuf, String> {
    let profile = app.state::<crate::profiles::ProfileState>().get();
    let dir = profile.data_root.join(sub);
    std::fs::create_dir_all(&dir).map_err(|e| format!("could not create {dir:?}: {e}"))?;
    Ok(dir)
}

fn extension_of(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin")
        .to_string()
}

fn mime_for_extension(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

async fn save_company_logo_impl(
    app: &AppHandle,
    pool: &SqlitePool,
    source_path: &str,
) -> Result<String, String> {
    let ext = extension_of(source_path);
    let dir = app_data_subdir(app, "branding")?;
    let dest = dir.join(format!("logo.{ext}"));

    std::fs::copy(source_path, &dest)
        .map_err(|e| format!("could not copy logo file: {e}"))?;

    let dest_str = dest.to_string_lossy().to_string();

    sqlx::query(
        "INSERT INTO settings (key, value, updated_at) VALUES ('company_logo_path', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(&dest_str)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(dest_str)
}

async fn save_customer_photo_impl(
    app: &AppHandle,
    pool: &SqlitePool,
    customer_id: i64,
    source_path: &str,
) -> Result<String, String> {
    let ext = extension_of(source_path);
    let dir = app_data_subdir(app, "photos")?;
    let dest = dir.join(format!("{customer_id}.{ext}"));

    std::fs::copy(source_path, &dest)
        .map_err(|e| format!("could not copy photo file: {e}"))?;

    let dest_str = dest.to_string_lossy().to_string();

    sqlx::query(
        "UPDATE customers SET photo_path = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    )
    .bind(&dest_str)
    .bind(customer_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(dest_str)
}

async fn add_customer_document_impl(
    app: &AppHandle,
    pool: &SqlitePool,
    customer_id: i64,
    doc_type: &str,
    source_path: &str,
    notes: Option<String>,
) -> Result<Document, String> {
    let ext = extension_of(source_path);
    let dir = app_data_subdir(app, &format!("documents/{customer_id}"))?;
    let file_name = format!(
        "{}_{}.{ext}",
        chrono::Utc::now().format("%Y%m%d%H%M%S%3f"),
        doc_type.replace(char::is_whitespace, "_")
    );
    let dest = dir.join(file_name);

    std::fs::copy(source_path, &dest)
        .map_err(|e| format!("could not copy document file: {e}"))?;

    let dest_str = dest.to_string_lossy().to_string();

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO documents (customer_id, doc_type, file_path, notes) VALUES (?, ?, ?, ?) RETURNING id",
    )
    .bind(customer_id)
    .bind(doc_type)
    .bind(&dest_str)
    .bind(&notes)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query_as::<_, Document>("SELECT * FROM documents WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())
}

async fn list_customer_documents_impl(
    pool: &SqlitePool,
    customer_id: i64,
) -> Result<Vec<Document>, sqlx::Error> {
    sqlx::query_as::<_, Document>(
        "SELECT * FROM documents WHERE customer_id = ? ORDER BY id DESC",
    )
    .bind(customer_id)
    .fetch_all(pool)
    .await
}

async fn delete_customer_document_impl(pool: &SqlitePool, id: i64) -> Result<(), String> {
    let file_path: Option<String> =
        sqlx::query_scalar("SELECT file_path FROM documents WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;

    sqlx::query("DELETE FROM documents WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(path) = file_path {
        let _ = std::fs::remove_file(path);
    }

    Ok(())
}

fn read_as_data_url_impl(path: &str) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("could not read {path}: {e}"))?;
    let ext = extension_of(path);
    let mime = mime_for_extension(&ext);
    let encoded = base64_encode(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

/// Minimal base64 encoder (standard alphabet, no external dependency).
fn base64_encode(data: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);

        out.push(ALPHABET[(b0 >> 2) as usize] as char);
        out.push(ALPHABET[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[(b2 & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[tauri::command]
pub async fn save_company_logo(
    app: AppHandle,
    db: tauri::State<'_, crate::db::Db>,
    source_path: String,
) -> Result<String, String> {
    save_company_logo_impl(&app, &db.get(), &source_path).await
}

#[tauri::command]
pub async fn save_customer_photo(
    app: AppHandle,
    db: tauri::State<'_, crate::db::Db>,
    customer_id: i64,
    source_path: String,
) -> Result<String, String> {
    save_customer_photo_impl(&app, &db.get(), customer_id, &source_path).await
}

#[tauri::command]
pub async fn add_customer_document(
    app: AppHandle,
    db: tauri::State<'_, crate::db::Db>,
    customer_id: i64,
    doc_type: String,
    source_path: String,
    notes: Option<String>,
) -> Result<Document, String> {
    add_customer_document_impl(&app, &db.get(), customer_id, &doc_type, &source_path, notes)
        .await
}

#[tauri::command]
pub async fn list_customer_documents(
    db: tauri::State<'_, crate::db::Db>,
    customer_id: i64,
) -> Result<Vec<Document>, String> {
    list_customer_documents_impl(&db.get(), customer_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_customer_document(
    db: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<(), String> {
    delete_customer_document_impl(&db.get(), id).await
}

#[tauri::command]
pub fn read_file_as_data_url(path: String) -> Result<String, String> {
    read_as_data_url_impl(&path)
}

/// Bundled at compile time from the repo's own `public/images.png` — the
/// out-of-the-box company logo for receipts and the sidebar. Never touches
/// the app's own icon/branding (window, taskbar, installer) — this only
/// seeds the *company* logo setting, the same one "Upload logo" in Settings
/// writes to.
const DEFAULT_LOGO_BYTES: &[u8] = include_bytes!("../../public/images.png");

/// Seeds the default company logo the first time the app runs with none
/// configured — a fresh install, or after "Reset all data" wipes the
/// `settings` table. Never overwrites a logo the user already uploaded (that
/// setting simply won't be empty), and a failure here must never block
/// startup.
async fn maybe_seed_default_company_logo_impl(
    pool: &SqlitePool,
    branding_dir: &Path,
) -> Result<(), sqlx::Error> {
    let existing: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key = 'company_logo_path'")
            .fetch_optional(pool)
            .await?;
    if existing.is_some() {
        return Ok(());
    }

    if std::fs::create_dir_all(branding_dir).is_err() {
        return Ok(());
    }
    let dest = branding_dir.join("logo.png");
    if std::fs::write(&dest, DEFAULT_LOGO_BYTES).is_err() {
        return Ok(());
    }

    let dest_str = dest.to_string_lossy().to_string();
    sqlx::query(
        "INSERT INTO settings (key, value, updated_at) VALUES ('company_logo_path', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(&dest_str)
    .execute(pool)
    .await?;

    Ok(())
}

pub(crate) async fn maybe_seed_default_company_logo(pool: &SqlitePool, data_root: &Path) {
    let _ = maybe_seed_default_company_logo_impl(pool, &data_root.join("branding")).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_known_vector() {
        assert_eq!(base64_encode(b"hello"), "aGVsbG8=");
        assert_eq!(base64_encode(b"hi"), "aGk=");
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn mime_lookup_covers_common_image_types() {
        assert_eq!(mime_for_extension("JPG"), "image/jpeg");
        assert_eq!(mime_for_extension("png"), "image/png");
        assert_eq!(mime_for_extension("weird"), "application/octet-stream");
    }

    async fn setup() -> sqlx::SqlitePool {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn seeds_the_default_logo_when_none_is_set() {
        let pool = setup().await;
        let dir = std::env::temp_dir().join(format!(
            "velan-logo-seed-test-{}-{}",
            std::process::id(),
            "fresh"
        ));
        let _cleanup = TempDir(dir.clone());

        maybe_seed_default_company_logo_impl(&pool, &dir)
            .await
            .unwrap();

        let saved: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key = 'company_logo_path'")
                .fetch_optional(&pool)
                .await
                .unwrap();
        let path = saved.expect("company_logo_path should now be set");
        assert_eq!(std::fs::read(&path).unwrap(), DEFAULT_LOGO_BYTES);
    }

    #[tokio::test]
    async fn does_not_overwrite_an_already_configured_logo() {
        let pool = setup().await;
        let dir = std::env::temp_dir().join(format!(
            "velan-logo-seed-test-{}-{}",
            std::process::id(),
            "existing"
        ));
        let _cleanup = TempDir(dir.clone());

        sqlx::query(
            "INSERT INTO settings (key, value) VALUES ('company_logo_path', '/custom/uploaded-logo.png')",
        )
        .execute(&pool)
        .await
        .unwrap();

        maybe_seed_default_company_logo_impl(&pool, &dir)
            .await
            .unwrap();

        let saved: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key = 'company_logo_path'")
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(saved, Some("/custom/uploaded-logo.png".to_string()));
        assert!(!dir.join("logo.png").exists());
    }

    struct TempDir(std::path::PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}
