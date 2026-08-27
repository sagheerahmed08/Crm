import type { CollectionFrequency } from "@/lib/types"

export const WEEKDAY_LABELS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const

function parseIsoDate(value: string): Date {
  const [y, m, d] = value.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
}

function addMonthsUtc(date: Date, months: number): Date {
  const totalMonths = date.getUTCFullYear() * 12 + date.getUTCMonth() + months
  const year = Math.floor(totalMonths / 12)
  const month = ((totalMonths % 12) + 12) % 12
  return new Date(Date.UTC(year, month, 1))
}

function mondayIndex(date: Date): number {
  return (date.getUTCDay() + 6) % 7 // Monday=0 .. Sunday=6
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000

/**
 * Mirrors the Rust `collection_dates_between` exactly: every calendar date in
 * `[start, end]` that counts as a collection day for `frequency`. Used only
 * to show a live "N payments of ₹X each" preview in the form — the backend
 * is the source of truth for what actually gets scheduled.
 */
function collectionDatesBetween(
  start: Date,
  end: Date,
  frequency: CollectionFrequency,
  collectionDay: number | null
): Date[] {
  if (end < start) return []

  if (frequency === "weekly") {
    const target = Math.min(6, Math.max(0, collectionDay ?? mondayIndex(start)))
    const offset = ((target - mondayIndex(start)) % 7 + 7) % 7
    const dates: Date[] = []
    let date = new Date(start.getTime() + offset * ONE_DAY_MS)
    while (date <= end) {
      dates.push(date)
      date = new Date(date.getTime() + 7 * ONE_DAY_MS)
    }
    return dates
  }

  if (frequency === "monthly") {
    const targetDay = Math.min(31, Math.max(1, collectionDay ?? start.getUTCDate()))
    const monthAnchor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1))
    const dates: Date[] = []
    let monthOffset = 0
    // Bounded by the number of months between start and end; safe to loop.
    while (true) {
      const monthStart = addMonthsUtc(monthAnchor, monthOffset)
      const day = Math.min(targetDay, daysInMonth(monthStart.getUTCFullYear(), monthStart.getUTCMonth()))
      const candidate = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), day))
      if (candidate > end) break
      if (candidate >= start) dates.push(candidate)
      monthOffset += 1
    }
    return dates
  }

  const dates: Date[] = []
  let date = start
  while (date <= end) {
    dates.push(date)
    date = new Date(date.getTime() + ONE_DAY_MS)
  }
  return dates
}

export type ScheduleSummary = {
  count: number
  installmentPaise: number
}

/** Returns null when there isn't enough info yet (missing dates) or when no
 * valid collection date falls in the range — the form shows nothing then,
 * letting the real submit-time validation surface the error.
 *
 * `customAmountPaise`, when given, is a round figure the collector and
 * customer agreed on (e.g. ₹100/day) rather than the even split — mirrors
 * the backend's `insert_schedule_rows_for_dates`: full installments at that
 * amount until the balance is paid off, capped at however many dates the
 * picked range actually has (too small an amount just means the preview's
 * `count` won't reach every date in the range; too large and the last one
 * absorbs the remainder same as the auto-computed path already did). */
export function computeScheduleSummary(
  startDate: string,
  expectedCompletionDate: string,
  frequency: CollectionFrequency,
  collectionDay: number | null,
  totalPayablePaise: number,
  customAmountPaise?: number | null
): ScheduleSummary | null {
  if (!startDate || !expectedCompletionDate) return null

  const start = parseIsoDate(startDate)
  const end = parseIsoDate(expectedCompletionDate)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null

  const dates = collectionDatesBetween(start, end, frequency, collectionDay)
  if (dates.length === 0) return null

  const count = dates.length

  if (customAmountPaise && customAmountPaise > 0) {
    let remaining = totalPayablePaise
    let used = 0
    for (let i = 0; i < count && remaining > 0; i++) {
      const isLast = i === count - 1
      const amount =
        isLast || customAmountPaise >= remaining ? remaining : customAmountPaise
      remaining -= amount
      used += 1
    }
    return { count: used, installmentPaise: customAmountPaise }
  }

  const installmentPaise = Math.max(1, Math.ceil(totalPayablePaise / count))
  return { count, installmentPaise }
}
