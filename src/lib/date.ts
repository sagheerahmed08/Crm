/** Local calendar date as YYYY-MM-DD. Never use `Date#toISOString().slice(0, 10)`
 * for "today" — it converts to UTC first, which lands on the previous day for
 * positive-UTC-offset timezones like India (IST) whenever local time is past
 * midnight but before the offset has rolled over in UTC (e.g. 00:30 IST is
 * still 19:00 UTC the previous day). */
export function toLocalIsoDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

export function todayIso(): string {
  return toLocalIsoDate(new Date())
}

/** Formats an ISO `YYYY-MM-DD` string for display (e.g. "08 Aug 2026").
 * Builds the `Date` from local Y/M/D parts rather than `new Date(iso)`,
 * which parses as UTC and can render as the previous day in
 * negative-UTC-offset timezones. */
export function formatDisplayDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number)
  return new Date(year, month - 1, day).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })
}
