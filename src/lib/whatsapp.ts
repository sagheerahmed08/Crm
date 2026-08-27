function normalizeIndianPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "")
  if (digits.length === 10) return `91${digits}`
  return digits
}

export function buildWhatsAppLink(phone: string, message: string): string {
  const target = normalizeIndianPhone(phone)
  return `https://wa.me/${target}?text=${encodeURIComponent(message)}`
}
