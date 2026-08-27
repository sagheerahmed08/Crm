// Single source of truth for what color a given kind of money value wears,
// so the same concept (e.g. an outstanding balance) always reads the same
// color everywhere it appears — dashboard, tables, dialogs, reminders — never
// decided per-page.
//
// - good      money collected/received/paid            green
// - warning   money due soon / not yet overdue          amber
// - info      a total/expected/principal magnitude      blue
// - critical  outstanding, overdue, missed, a reversal  red
// - serious   (badge-only severity tier, see below)      orange
// - neutral   no particular status
export type ValueTone =
  | "good"
  | "warning"
  | "serious"
  | "critical"
  | "info"
  | "neutral"

export const VALUE_TONE_CLASS: Record<ValueTone, string> = {
  good: "text-green-600",
  warning: "text-amber-600",
  serious: "text-orange-600",
  critical: "text-red-600",
  info: "text-blue-600",
  neutral: "",
}

/** Same roles, as a Badge `variant` — for status chips (days-overdue,
 * account status) that should track the same tone as the value next to them.
 * Existing badge usages (severity chips, Paid/Pending, etc.) are unchanged by
 * this table; "info" has no badge treatment yet, so it falls back to outline. */
export const VALUE_TONE_BADGE_VARIANT: Record<
  ValueTone,
  "good" | "warning" | "serious" | "destructive" | "secondary" | "outline"
> = {
  good: "good",
  warning: "warning",
  serious: "serious",
  critical: "destructive",
  info: "outline",
  neutral: "secondary",
}

/** For a signed ledger/receipt amount: negative (a reversal/refund) is
 * always critical (red). Positive defaults to "good" (green, e.g. a
 * Payments-page "Received" column) — pass `positiveTone: "info"` for
 * contexts where a normal positive amount should read blue instead (e.g. a
 * receipt's plain "Amount"). Never neutral — a payment amount always means
 * one or the other. */
export function toneForSignedAmount(
  amount: number,
  positiveTone: ValueTone = "good"
): ValueTone {
  return amount < 0 ? "critical" : positiveTone
}
