mod collection;
mod commands;
mod customer_references;
mod customers;
mod dashboard;
mod db;
mod due_overdue;
mod export;
mod files;
mod finance;
mod import;
mod payments;
mod profiles;
mod receipts;
mod reminders;
mod reports;
mod settings;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            // Which user (profile) the app starts as. Switching users later
            // swaps both of these in place — see `profiles::switch_profile`.
            let profile = profiles::resolve_active_profile(&handle)?;
            let backup_tag = profiles::backup_file_tag(&profile);
            let pool = tauri::async_runtime::block_on(db::init_pool_at(&profile.db_path()))?;
            tauri::async_runtime::block_on(settings::maybe_run_scheduled_backup(
                &pool,
                backup_tag.as_deref(),
            ));
            tauri::async_runtime::block_on(finance::maybe_backfill_interest_excluded_schedules(
                &pool,
            ));
            tauri::async_runtime::block_on(files::maybe_seed_default_company_logo(
                &pool,
                &profile.data_root,
            ));
            app.manage(profiles::ProfileState::new(profile));
            app.manage(db::Db::new(pool));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::db_health_check,
            customers::list_customers,
            customers::list_deleted_customers,
            customers::restore_customer,
            customers::get_customer,
            customers::create_customer,
            customers::update_customer,
            customers::set_customer_active,
            customers::delete_customer,
            finance::list_finance_accounts,
            finance::get_finance_account,
            finance::create_finance_account,
            finance::update_finance_account,
            finance::set_finance_status,
            finance::get_finance_period_summary,
            finance::get_finance_account_summary,
            payments::create_payment,
            payments::update_payment,
            payments::reverse_payment,
            payments::list_ledger,
            collection::get_todays_collection,
            due_overdue::get_due_overdue,
            customer_references::list_customer_references,
            customer_references::add_customer_reference,
            customer_references::update_customer_reference,
            customer_references::delete_customer_reference,
            files::save_customer_photo,
            files::add_customer_document,
            files::list_customer_documents,
            files::delete_customer_document,
            files::read_file_as_data_url,
            dashboard::get_dashboard_summary,
            settings::get_company_settings,
            settings::update_company_settings,
            settings::get_backup_settings,
            settings::update_backup_settings,
            settings::backup_now,
            settings::reset_all_data,
            files::save_company_logo,
            receipts::list_receipts,
            receipts::get_receipt,
            receipts::mark_receipt_printed,
            reminders::get_reminders_feed,
            reminders::create_manual_reminder,
            reminders::list_manual_reminders,
            reminders::mark_reminder_sent,
            reminders::dismiss_reminder,
            reports::get_collection_report,
            reports::get_cash_vs_upi_report,
            reports::get_interest_profit_report,
            reports::list_completed_finance,
            import::list_spreadsheet_sheets,
            import::read_spreadsheet_rows,
            export::write_xlsx,
            profiles::list_profiles,
            profiles::create_profile,
            profiles::rename_profile,
            profiles::switch_profile,
            profiles::delete_current_profile,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
