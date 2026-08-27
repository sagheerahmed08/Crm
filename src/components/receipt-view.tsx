import { forwardRef } from "react"

import type { CompanySettings, ReceiptDetail } from "@/lib/types"
import { formatPaise } from "@/lib/currency"
import { cn } from "@/lib/utils"
import { VALUE_TONE_CLASS, toneForSignedAmount } from "@/lib/value-tone"
import { Separator } from "@/components/ui/separator"

const modeLabel: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank transfer",
}

export const ReceiptView = forwardRef<
  HTMLDivElement,
  {
    receipt: ReceiptDetail
    company: CompanySettings
    logoUrl?: string | null
    className?: string
  }
>(function ReceiptView({ receipt, company, logoUrl, className }, ref) {
  const collectedAt = new Date(receipt.collected_at)

  return (
    <div
      ref={ref}
      className={cn("flex flex-col gap-3 bg-white p-6 text-black", className)}
    >
      <div className="flex flex-col items-center gap-1 text-center">
        {logoUrl && (
          <img src={logoUrl} alt="" className="mb-1 h-14 w-auto object-contain" />
        )}
        <p className="text-lg font-semibold">
          {company.company_name ?? "Velan Finance"}
        </p>
        {company.company_address && (
          <p className="text-xs">{company.company_address}</p>
        )}
        {company.company_phone && (
          <p className="text-xs">{company.company_phone}</p>
        )}
      </div>

      <Separator />

      <div className="text-center">
        <p className="text-sm font-semibold tracking-wide">PAYMENT RECEIPT</p>
        <p className="text-xs text-gray-600">Receipt: {receipt.receipt_code}</p>
      </div>

      <div className="text-sm">
        <p>Customer: {receipt.customer_name}</p>
        <p>Finance ID: {receipt.finance_code}</p>
      </div>

      <Separator />

      <div className="flex flex-col gap-1 text-sm">
        <div className="flex justify-between">
          <span>Previous Balance</span>
          <span>{formatPaise(receipt.previous_balance)}</span>
        </div>
        <div className="flex justify-between">
          <span>Amount Received</span>
          <span
            className={
              VALUE_TONE_CLASS[
                toneForSignedAmount(receipt.amount_received, "info")
              ]
            }
          >
            {formatPaise(receipt.amount_received)}
          </span>
        </div>
        <Separator className="my-1" />
        <div className="flex justify-between font-semibold">
          <span>Remaining Balance</span>
          <span
            className={
              receipt.remaining_balance > 0 ? VALUE_TONE_CLASS.critical : undefined
            }
          >
            {formatPaise(receipt.remaining_balance)}
          </span>
        </div>
      </div>

      <Separator />

      <div className="text-xs text-gray-600">
        <p>
          {collectedAt.toLocaleDateString("en-GB")}{" "}
          {collectedAt.toLocaleTimeString("en-IN", {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </p>
        <p>Payment: {modeLabel[receipt.payment_mode]}</p>
      </div>
    </div>
  )
})
