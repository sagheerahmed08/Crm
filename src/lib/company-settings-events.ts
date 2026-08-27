// A page that saves company settings (name/logo) dispatches this so any
// mounted component — currently just the sidebar — can refetch and reflect
// the change immediately, without needing a shared state store.
export const COMPANY_SETTINGS_UPDATED_EVENT = "company-settings-updated"

export function notifyCompanySettingsUpdated() {
  window.dispatchEvent(new Event(COMPANY_SETTINGS_UPDATED_EVENT))
}
