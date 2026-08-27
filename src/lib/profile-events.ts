// Dispatched after the backend has finished switching users (the database
// pool is already swapped). Anything showing user-specific data listens and
// refetches: the layout remounts the current page, the sidebar reloads the
// new user's company name/logo, and the switcher re-reads who is active.
// This is what makes switching seamless — no reload, no restart, no flash.
export const PROFILE_SWITCHED_EVENT = "profile-switched"

export function notifyProfileSwitched() {
  window.dispatchEvent(new Event(PROFILE_SWITCHED_EVENT))
}
