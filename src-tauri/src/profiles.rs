//! Multi-user support. Each "profile" is a completely separate dataset: its
//! own SQLite database file (and its own photos/documents/branding folders),
//! so two users never see each other's customers, finance accounts, or
//! settings.
//!
//! The default profile keeps the app's original storage layout untouched —
//! `velan-finance.sqlite3` and `photos/`/`documents/`/`branding/` directly
//! under the app data dir — so installs that predate profiles carry on
//! exactly as before, as the first user. Every additional profile lives
//! under `profiles/<id>/` with the same internal layout.
//!
//! Which profiles exist and which one is active is tracked in a small
//! `profiles.json` in the app data dir — deliberately *outside* any per-user
//! database. Switching writes the new active id there and restarts the app,
//! so the whole backend simply boots against the other database; no query
//! anywhere needs to know profiles exist.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};

use crate::db;

pub const DEFAULT_PROFILE_ID: &str = "default";
const DB_FILE_NAME: &str = "velan-finance.sqlite3";
const REGISTRY_FILE: &str = "profiles.json";

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ProfileEntry {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ProfilesRegistry {
    pub active_profile_id: String,
    pub profiles: Vec<ProfileEntry>,
}

impl ProfilesRegistry {
    fn with_default_only() -> Self {
        ProfilesRegistry {
            active_profile_id: DEFAULT_PROFILE_ID.to_string(),
            profiles: vec![ProfileEntry {
                id: DEFAULT_PROFILE_ID.to_string(),
                name: "User 1".to_string(),
            }],
        }
    }
}

/// The profile the app is currently running as. `data_root` is where this
/// profile's database and uploaded files live.
#[derive(Clone)]
pub struct ActiveProfile {
    pub id: String,
    pub data_root: PathBuf,
}

impl ActiveProfile {
    pub fn db_path(&self) -> PathBuf {
        self.data_root.join(DB_FILE_NAME)
    }
}

/// Managed state holding the active profile behind a lock, so switching
/// users can swap it in place together with the database pool (`db::Db`).
pub struct ProfileState(std::sync::RwLock<ActiveProfile>);

impl ProfileState {
    pub fn new(profile: ActiveProfile) -> Self {
        ProfileState(std::sync::RwLock::new(profile))
    }

    pub fn get(&self) -> ActiveProfile {
        self.0.read().expect("profile lock poisoned").clone()
    }

    pub fn replace(&self, new_profile: ActiveProfile) {
        *self.0.write().expect("profile lock poisoned") = new_profile;
    }
}

/// Tag baked into backup filenames so several users backing up into the
/// same folder stay tellable apart. None for the default user, keeping its
/// original backup filename format byte-for-byte.
pub(crate) fn backup_file_tag(profile: &ActiveProfile) -> Option<String> {
    (profile.id != DEFAULT_PROFILE_ID).then(|| profile.id.clone())
}

fn profile_data_root(data_dir: &Path, profile_id: &str) -> PathBuf {
    if profile_id == DEFAULT_PROFILE_ID {
        data_dir.to_path_buf()
    } else {
        data_dir.join("profiles").join(profile_id)
    }
}

/// Reads `profiles.json`, falling back to a default-only registry if it's
/// missing or unreadable, and normalizing whatever it holds: there is always
/// at least one profile, and the active id always points at a real one.
///
/// Note it only conjures the default profile when the list is *empty* — a
/// fresh install or an unreadable file. Once other users exist the default
/// one can be deleted like any other, and must not come back to life on the
/// next read.
pub(crate) fn load_registry(data_dir: &Path) -> ProfilesRegistry {
    let mut registry = std::fs::read_to_string(data_dir.join(REGISTRY_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str::<ProfilesRegistry>(&raw).ok())
        .unwrap_or_else(ProfilesRegistry::with_default_only);

    if registry.profiles.is_empty() {
        registry = ProfilesRegistry::with_default_only();
    }
    if !registry
        .profiles
        .iter()
        .any(|p| p.id == registry.active_profile_id)
    {
        registry.active_profile_id = registry.profiles[0].id.clone();
    }

    registry
}

pub(crate) fn save_registry(data_dir: &Path, registry: &ProfilesRegistry) -> Result<(), String> {
    let json = serde_json::to_string_pretty(registry)
        .map_err(|e| format!("could not serialize profiles registry: {e}"))?;
    std::fs::write(data_dir.join(REGISTRY_FILE), json)
        .map_err(|e| format!("could not write profiles registry: {e}"))
}

fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("could not resolve app data dir: {e}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create app data dir {dir:?}: {e}"))?;
    Ok(dir)
}

fn profile_for_id(data_dir: &Path, id: &str) -> Result<ActiveProfile, String> {
    let data_root = profile_data_root(data_dir, id);
    std::fs::create_dir_all(&data_root)
        .map_err(|e| format!("could not create profile data dir {data_root:?}: {e}"))?;
    Ok(ActiveProfile {
        id: id.to_string(),
        data_root,
    })
}

/// Called once at startup, before the database pool is opened: figures out
/// which profile is active and where its data lives.
pub fn resolve_active_profile(app: &AppHandle) -> Result<ActiveProfile, String> {
    let data_dir = app_data_dir(app)?;
    let registry = load_registry(&data_dir);
    profile_for_id(&data_dir, &registry.active_profile_id)
}

/// Copies the current user's company identity (name/address/phone + logo
/// file) into a freshly created profile's database, so its receipts print
/// correctly from day one. Everything else — customers, finance, payments —
/// deliberately starts empty. The logo copy is best-effort: a missing or
/// unreadable source file just means the new profile starts with the
/// seeded default logo instead.
async fn copy_company_identity(
    source_pool: &SqlitePool,
    dest_pool: &SqlitePool,
    dest_root: &Path,
) -> Result<(), String> {
    let source = crate::settings::get_company_settings_impl(source_pool)
        .await
        .map_err(|e| e.to_string())?;

    for (key, value) in [
        ("company_name", &source.company_name),
        ("company_address", &source.company_address),
        ("company_phone", &source.company_phone),
    ] {
        if let Some(v) = value {
            sqlx::query(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            )
            .bind(key)
            .bind(v)
            .execute(dest_pool)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    if let Some(source_logo) = &source.company_logo_path {
        let source_logo = Path::new(source_logo);
        if source_logo.is_file() {
            let ext = source_logo
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("png");
            let branding_dir = dest_root.join("branding");
            if std::fs::create_dir_all(&branding_dir).is_ok() {
                let dest_logo = branding_dir.join(format!("logo.{ext}"));
                if std::fs::copy(source_logo, &dest_logo).is_ok() {
                    sqlx::query(
                        "INSERT INTO settings (key, value, updated_at) VALUES ('company_logo_path', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    )
                    .bind(dest_logo.to_string_lossy().to_string())
                    .execute(dest_pool)
                    .await
                    .map_err(|e| e.to_string())?;
                }
            }
        }
    }

    Ok(())
}

pub(crate) async fn create_profile_impl(
    data_dir: &Path,
    active_pool: &SqlitePool,
    name: &str,
) -> Result<ProfileEntry, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a name for the new user".to_string());
    }

    let mut registry = load_registry(data_dir);
    if registry
        .profiles
        .iter()
        .any(|p| p.name.trim().eq_ignore_ascii_case(name))
    {
        return Err(format!("A user named \"{name}\" already exists"));
    }

    // Sequential ids ("user-2", "user-3", ...) — the default profile counts
    // as user 1. Skips any id whose folder already exists on disk, so a
    // profile removed from the registry by hand can never have its leftover
    // data silently adopted by a new user.
    let mut n: u32 = 2;
    let id = loop {
        let candidate = format!("user-{n}");
        let taken = registry.profiles.iter().any(|p| p.id == candidate)
            || profile_data_root(data_dir, &candidate).exists();
        if !taken {
            break candidate;
        }
        n += 1;
    };

    let data_root = profile_data_root(data_dir, &id);
    std::fs::create_dir_all(&data_root)
        .map_err(|e| format!("could not create profile data dir {data_root:?}: {e}"))?;

    let db_path = data_root.join(DB_FILE_NAME);
    let new_pool = db::init_pool_at(&db_path).await?;
    let copy_result = copy_company_identity(active_pool, &new_pool, &data_root).await;
    new_pool.close().await;
    copy_result?;

    let entry = ProfileEntry {
        id,
        name: name.to_string(),
    };
    registry.profiles.push(entry.clone());
    save_registry(data_dir, &registry)?;

    Ok(entry)
}

pub(crate) fn set_active_profile_impl(data_dir: &Path, id: &str) -> Result<(), String> {
    let mut registry = load_registry(data_dir);
    if !registry.profiles.iter().any(|p| p.id == id) {
        return Err(format!("Unknown user: {id}"));
    }
    registry.active_profile_id = id.to_string();
    save_registry(data_dir, &registry)
}

/// Everything one profile owns on disk, relative to its data root.
const PROFILE_OWNED_ENTRIES: [&str; 3] = ["photos", "documents", "branding"];

/// Permanently removes a profile's data from disk.
///
/// A non-default profile owns its whole `profiles/<id>/` folder, so that
/// goes wholesale. The **default** profile is the delicate one: its data
/// root *is* the app data dir, shared with `profiles.json` and every other
/// user's folder, so deleting it recursively would take every other user
/// with it. Only the things it actually owns are removed instead.
///
/// Best-effort throughout: a file held open elsewhere leaves a leftover,
/// which is recoverable, whereas refusing to finish would leave the user
/// half-deleted.
fn delete_profile_files(data_dir: &Path, id: &str) {
    let root = profile_data_root(data_dir, id);

    if id != DEFAULT_PROFILE_ID {
        let _ = std::fs::remove_dir_all(&root);
        return;
    }

    let db = root.join(DB_FILE_NAME);
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut path = db.clone().into_os_string();
        path.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(path));
    }
    for entry in PROFILE_OWNED_ENTRIES {
        let _ = std::fs::remove_dir_all(root.join(entry));
    }
}

/// Drops a profile from the registry and hands back whichever profile
/// should take over as active. Refuses to remove the last one — the app
/// always has a user — and writes the registry before any file is touched,
/// so an interrupted delete leaves a consistent list pointing at a profile
/// that still exists.
pub(crate) fn remove_profile_from_registry(
    data_dir: &Path,
    id: &str,
) -> Result<ProfileEntry, String> {
    let mut registry = load_registry(data_dir);

    if !registry.profiles.iter().any(|p| p.id == id) {
        return Err(format!("Unknown user: {id}"));
    }
    if registry.profiles.len() < 2 {
        return Err("This is the only user, so it can't be deleted".to_string());
    }

    registry.profiles.retain(|p| p.id != id);
    let next = registry.profiles[0].clone();
    registry.active_profile_id = next.id.clone();
    save_registry(data_dir, &registry)?;

    Ok(next)
}

/// Renames a user. Only the display name changes — the profile id, its
/// folder, and its database stay exactly where they are, so a rename can
/// never touch data.
pub(crate) fn rename_profile_impl(
    data_dir: &Path,
    id: &str,
    new_name: &str,
) -> Result<ProfileEntry, String> {
    let new_name = new_name.trim();
    if new_name.is_empty() {
        return Err("Enter a name for the user".to_string());
    }

    let mut registry = load_registry(data_dir);
    if registry
        .profiles
        .iter()
        .any(|p| p.id != id && p.name.trim().eq_ignore_ascii_case(new_name))
    {
        return Err(format!("A user named \"{new_name}\" already exists"));
    }

    let entry = registry
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("Unknown user: {id}"))?;
    entry.name = new_name.to_string();
    let renamed = entry.clone();

    save_registry(data_dir, &registry)?;
    Ok(renamed)
}

#[derive(Serialize)]
pub struct ProfilesInfo {
    pub active_id: String,
    pub profiles: Vec<ProfileEntry>,
}

#[tauri::command]
pub fn list_profiles(app: AppHandle) -> Result<ProfilesInfo, String> {
    let data_dir = app_data_dir(&app)?;
    let registry = load_registry(&data_dir);
    Ok(ProfilesInfo {
        active_id: registry.active_profile_id,
        profiles: registry.profiles,
    })
}

#[tauri::command]
pub async fn create_profile(
    app: AppHandle,
    db: tauri::State<'_, crate::db::Db>,
    name: String,
) -> Result<ProfileEntry, String> {
    let data_dir = app_data_dir(&app)?;
    create_profile_impl(&data_dir, &db.get(), &name).await
}

#[tauri::command]
pub fn rename_profile(app: AppHandle, id: String, name: String) -> Result<ProfileEntry, String> {
    let data_dir = app_data_dir(&app)?;
    rename_profile_impl(&data_dir, &id, &name)
}

/// Makes `id` the profile the running app is using — no restart. Opens
/// (and migrates if needed) its database, runs the same per-profile startup
/// tasks a fresh launch would, then swaps the managed pool and profile
/// state; the frontend reloads its UI over the new data. Commands already
/// in flight finish safely against the old pool before it closes.
async fn activate_profile(
    data_dir: &Path,
    db: &crate::db::Db,
    profile_state: &ProfileState,
    id: &str,
) -> Result<(), String> {
    let new_profile = profile_for_id(data_dir, id)?;
    let new_pool = db::init_pool_at(&new_profile.db_path()).await?;

    crate::settings::maybe_run_scheduled_backup(
        &new_pool,
        backup_file_tag(&new_profile).as_deref(),
    )
    .await;
    crate::finance::maybe_backfill_interest_excluded_schedules(&new_pool).await;
    crate::files::maybe_seed_default_company_logo(&new_pool, &new_profile.data_root).await;

    let old_pool = db.replace(new_pool);
    profile_state.replace(new_profile);
    // `close()` lets queries already holding a connection finish before it
    // shuts the old database down; only new acquires are refused, and those
    // all go to the new pool by now. It also releases the database file,
    // which Windows requires before that file can be deleted.
    old_pool.close().await;

    Ok(())
}

/// Switches users in place. The new active id is persisted first, so even a
/// crash mid-switch just boots into the target user.
#[tauri::command]
pub async fn switch_profile(
    app: AppHandle,
    db: tauri::State<'_, crate::db::Db>,
    profile_state: tauri::State<'_, ProfileState>,
    id: String,
) -> Result<(), String> {
    let data_dir = app_data_dir(&app)?;
    if load_registry(&data_dir).active_profile_id == id {
        return Ok(());
    }
    set_active_profile_impl(&data_dir, &id)?;
    activate_profile(&data_dir, &db, &profile_state, &id).await
}

/// Permanently deletes the user currently in use, then lands on another
/// one. Order matters: the app moves to the surviving user *first*, which
/// closes the database about to be deleted, and only then drops the
/// registry entry and removes the files. Returns the name of the user now
/// in use.
#[tauri::command]
pub async fn delete_current_profile(
    app: AppHandle,
    db: tauri::State<'_, crate::db::Db>,
    profile_state: tauri::State<'_, ProfileState>,
) -> Result<String, String> {
    let data_dir = app_data_dir(&app)?;
    let doomed_id = profile_state.get().id;

    let next = load_registry(&data_dir)
        .profiles
        .into_iter()
        .find(|p| p.id != doomed_id)
        .ok_or_else(|| "This is the only user, so it can't be deleted".to_string())?;

    activate_profile(&data_dir, &db, &profile_state, &next.id).await?;
    remove_profile_from_registry(&data_dir, &doomed_id)?;
    delete_profile_files(&data_dir, &doomed_id);

    Ok(next.name)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "velan-profiles-test-{}-{tag}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    async fn migrated_memory_pool() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[test]
    fn fresh_install_resolves_to_the_default_profile() {
        let dir = TempDir::new("fresh");

        let registry = load_registry(&dir.0);
        assert_eq!(registry.active_profile_id, DEFAULT_PROFILE_ID);
        assert_eq!(registry.profiles.len(), 1);
        assert_eq!(registry.profiles[0].id, DEFAULT_PROFILE_ID);

        // The default profile's data root IS the app data dir — the
        // pre-profiles storage layout, byte for byte.
        assert_eq!(profile_data_root(&dir.0, DEFAULT_PROFILE_ID), dir.0);
    }

    #[tokio::test]
    async fn create_profile_makes_an_isolated_migrated_db_and_copies_company_info() {
        let dir = TempDir::new("create");
        let active = migrated_memory_pool().await;

        // The "current" user has company info and an uploaded logo on disk.
        let logo_src = dir.0.join("uploaded-logo.png");
        std::fs::write(&logo_src, b"fake-png-bytes").unwrap();
        for (key, value) in [
            ("company_name", "Velan Finance"),
            ("company_phone", "9999999999"),
            ("company_logo_path", logo_src.to_str().unwrap()),
        ] {
            sqlx::query("INSERT INTO settings (key, value) VALUES (?, ?)")
                .bind(key)
                .bind(value)
                .execute(&active)
                .await
                .unwrap();
        }
        // ...and business data that must NOT leak into the new user.
        sqlx::query("INSERT INTO customers (customer_code, name) VALUES ('CUST-000001', 'Only Mine')")
            .execute(&active)
            .await
            .unwrap();

        let entry = create_profile_impl(&dir.0, &active, "  Shop Two  ")
            .await
            .unwrap();
        assert_eq!(entry.id, "user-2");
        assert_eq!(entry.name, "Shop Two");

        let registry = load_registry(&dir.0);
        assert_eq!(registry.profiles.len(), 2);
        // Creating never switches by itself — the caller decides that.
        assert_eq!(registry.active_profile_id, DEFAULT_PROFILE_ID);

        let new_db = profile_data_root(&dir.0, "user-2").join(DB_FILE_NAME);
        assert!(new_db.is_file());
        let new_pool = db::init_pool_at(&new_db).await.unwrap();

        let customer_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM customers")
            .fetch_one(&new_pool)
            .await
            .unwrap();
        assert_eq!(customer_count, 0);

        let copied_name: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key = 'company_name'")
                .fetch_optional(&new_pool)
                .await
                .unwrap();
        assert_eq!(copied_name, Some("Velan Finance".to_string()));

        let copied_logo: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key = 'company_logo_path'")
                .fetch_optional(&new_pool)
                .await
                .unwrap();
        let copied_logo = copied_logo.expect("logo path copied");
        // The new profile points at its OWN copy of the logo file, not the
        // original — deleting one user's logo can never break the other's.
        assert_ne!(copied_logo, logo_src.to_string_lossy());
        assert!(Path::new(&copied_logo).is_file());

        new_pool.close().await;
    }

    #[tokio::test]
    async fn duplicate_and_empty_names_are_rejected_and_ids_stay_sequential() {
        let dir = TempDir::new("names");
        let active = migrated_memory_pool().await;

        assert!(create_profile_impl(&dir.0, &active, "   ").await.is_err());

        let second = create_profile_impl(&dir.0, &active, "Branch A").await.unwrap();
        let third = create_profile_impl(&dir.0, &active, "Branch B").await.unwrap();
        assert_eq!(second.id, "user-2");
        assert_eq!(third.id, "user-3");

        let err = create_profile_impl(&dir.0, &active, "branch a")
            .await
            .unwrap_err();
        assert!(err.contains("already exists"));
    }

    #[test]
    fn switching_validates_the_target_and_survives_a_corrupt_registry() {
        let dir = TempDir::new("switch");

        assert!(set_active_profile_impl(&dir.0, "user-99").is_err());

        let mut registry = load_registry(&dir.0);
        registry.profiles.push(ProfileEntry {
            id: "user-2".to_string(),
            name: "Second".to_string(),
        });
        save_registry(&dir.0, &registry).unwrap();

        set_active_profile_impl(&dir.0, "user-2").unwrap();
        assert_eq!(load_registry(&dir.0).active_profile_id, "user-2");

        // A hand-mangled registry file must never brick startup: it falls
        // back to the default profile rather than erroring.
        std::fs::write(dir.0.join(REGISTRY_FILE), "{not valid json").unwrap();
        let recovered = load_registry(&dir.0);
        assert_eq!(recovered.active_profile_id, DEFAULT_PROFILE_ID);
    }

    /// Walks the exact sequence `switch_profile` performs — persist the new
    /// active id, resolve that profile, open its database — twice, to prove
    /// an in-place switch really lands on a different dataset and that
    /// switching back still sees the first user's rows untouched.
    #[tokio::test]
    async fn switching_users_lands_on_an_isolated_database_and_back_again() {
        let dir = TempDir::new("switch-isolation");

        // User 1 (the default profile) with a customer of their own.
        let first_profile = profile_for_id(&dir.0, DEFAULT_PROFILE_ID).unwrap();
        let first_pool = db::init_pool_at(&first_profile.db_path()).await.unwrap();
        sqlx::query("INSERT INTO customers (customer_code, name) VALUES ('CUST-000001', 'Belongs To One')")
            .execute(&first_pool)
            .await
            .unwrap();

        let second = create_profile_impl(&dir.0, &first_pool, "Second").await.unwrap();
        first_pool.close().await;

        // Switch to user 2.
        set_active_profile_impl(&dir.0, &second.id).unwrap();
        let second_profile = profile_for_id(&dir.0, &second.id).unwrap();
        assert_ne!(second_profile.db_path(), first_profile.db_path());
        let second_pool = db::init_pool_at(&second_profile.db_path()).await.unwrap();

        // User 1's customer is nowhere to be seen here.
        let names: Vec<String> = sqlx::query_scalar("SELECT name FROM customers")
            .fetch_all(&second_pool)
            .await
            .unwrap();
        assert!(names.is_empty());

        sqlx::query("INSERT INTO customers (customer_code, name) VALUES ('CUST-000001', 'Belongs To Two')")
            .execute(&second_pool)
            .await
            .unwrap();
        second_pool.close().await;

        // Switch back: user 1 still has exactly their own row.
        set_active_profile_impl(&dir.0, DEFAULT_PROFILE_ID).unwrap();
        let back = profile_for_id(&dir.0, DEFAULT_PROFILE_ID).unwrap();
        assert_eq!(back.db_path(), first_profile.db_path());
        let back_pool = db::init_pool_at(&back.db_path()).await.unwrap();
        let names: Vec<String> = sqlx::query_scalar("SELECT name FROM customers")
            .fetch_all(&back_pool)
            .await
            .unwrap();
        assert_eq!(names, vec!["Belongs To One".to_string()]);
        back_pool.close().await;
    }

    /// Deleting the **default** profile is the dangerous case: its data root
    /// is the app data dir itself, so a naive recursive delete would take
    /// `profiles.json` and every other user's folder with it.
    #[tokio::test]
    async fn deleting_the_default_user_leaves_every_other_user_intact() {
        let dir = TempDir::new("delete-default");
        let first = profile_for_id(&dir.0, DEFAULT_PROFILE_ID).unwrap();
        let first_pool = db::init_pool_at(&first.db_path()).await.unwrap();
        let second = create_profile_impl(&dir.0, &first_pool, "Second").await.unwrap();
        first_pool.close().await;

        // Give the default user files of the kind it actually owns.
        std::fs::create_dir_all(first.data_root.join("photos")).unwrap();
        std::fs::write(first.data_root.join("photos/1.png"), b"x").unwrap();
        std::fs::create_dir_all(first.data_root.join("documents/1")).unwrap();
        std::fs::write(first.data_root.join("documents/1/id.pdf"), b"x").unwrap();

        let second_root = profile_data_root(&dir.0, &second.id);
        std::fs::write(second_root.join("keep-me.txt"), b"x").unwrap();

        let next = remove_profile_from_registry(&dir.0, DEFAULT_PROFILE_ID).unwrap();
        assert_eq!(next.id, second.id, "the survivor becomes active");
        delete_profile_files(&dir.0, DEFAULT_PROFILE_ID);

        // The default user's own data is gone...
        assert!(!first.db_path().exists());
        assert!(!first.data_root.join("photos").exists());
        assert!(!first.data_root.join("documents").exists());

        // ...while everything that is not its own survives untouched.
        assert!(dir.0.join(REGISTRY_FILE).is_file(), "registry survived");
        assert!(second_root.join(DB_FILE_NAME).is_file(), "other user's db survived");
        assert!(second_root.join("keep-me.txt").is_file());

        // And it stays deleted — the registry must not resurrect it.
        let registry = load_registry(&dir.0);
        assert_eq!(registry.profiles.len(), 1);
        assert_eq!(registry.profiles[0].id, second.id);
        assert_eq!(registry.active_profile_id, second.id);
    }

    #[tokio::test]
    async fn deleting_a_normal_user_removes_only_its_own_folder() {
        let dir = TempDir::new("delete-normal");
        let first = profile_for_id(&dir.0, DEFAULT_PROFILE_ID).unwrap();
        let first_pool = db::init_pool_at(&first.db_path()).await.unwrap();
        let second = create_profile_impl(&dir.0, &first_pool, "Second").await.unwrap();
        first_pool.close().await;

        let second_root = profile_data_root(&dir.0, &second.id);
        assert!(second_root.join(DB_FILE_NAME).is_file());

        let next = remove_profile_from_registry(&dir.0, &second.id).unwrap();
        assert_eq!(next.id, DEFAULT_PROFILE_ID);
        delete_profile_files(&dir.0, &second.id);

        assert!(!second_root.exists(), "its whole folder is gone");
        assert!(first.db_path().is_file(), "the remaining user is untouched");
        assert_eq!(load_registry(&dir.0).profiles.len(), 1);
    }

    #[test]
    fn the_last_remaining_user_cannot_be_deleted() {
        let dir = TempDir::new("delete-last");
        let err = remove_profile_from_registry(&dir.0, DEFAULT_PROFILE_ID).unwrap_err();
        assert!(err.contains("only user"), "got {err}");
        assert!(remove_profile_from_registry(&dir.0, "user-99").is_err());
        // Nothing was removed by the refused attempts.
        assert_eq!(load_registry(&dir.0).profiles.len(), 1);
    }

    #[tokio::test]
    async fn rename_changes_only_the_display_name_and_validates() {
        let dir = TempDir::new("rename");
        let active = migrated_memory_pool().await;
        let created = create_profile_impl(&dir.0, &active, "Branch A").await.unwrap();

        // The default user can be renamed too.
        let renamed = rename_profile_impl(&dir.0, DEFAULT_PROFILE_ID, "Main Shop").unwrap();
        assert_eq!(renamed.id, DEFAULT_PROFILE_ID);
        assert_eq!(renamed.name, "Main Shop");

        let renamed = rename_profile_impl(&dir.0, &created.id, "  Branch B  ").unwrap();
        assert_eq!(renamed.id, created.id);
        assert_eq!(renamed.name, "Branch B");

        // Persisted, and the id / data location never changed.
        let registry = load_registry(&dir.0);
        let entry = registry.profiles.iter().find(|p| p.id == created.id).unwrap();
        assert_eq!(entry.name, "Branch B");
        assert!(profile_data_root(&dir.0, &created.id).join(DB_FILE_NAME).is_file());

        assert!(rename_profile_impl(&dir.0, &created.id, "   ").is_err());
        assert!(rename_profile_impl(&dir.0, "user-99", "Ghost").is_err());
        let err = rename_profile_impl(&dir.0, &created.id, "main shop").unwrap_err();
        assert!(err.contains("already exists"));
        // Renaming a user to (a re-cased version of) its own name is fine.
        rename_profile_impl(&dir.0, &created.id, "BRANCH B").unwrap();
    }
}
