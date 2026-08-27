const formatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
})

/** Amounts are stored as integer paise; this expects paise and formats as rupees. */
export function formatPaise(paise: number): string {
  return formatter.format(paise / 100)
}
