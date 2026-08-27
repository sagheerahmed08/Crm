import { useEffect } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { z } from "zod"

import { todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_CLASS } from "@/lib/value-tone"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"

const optionalText = z
  .string()
  .trim()
  .transform((v) => (v.length === 0 ? null : v))
  .nullable()

const paymentSchema = z.object({
  amount: z.number().positive("Enter the amount received"),
  payment_type: z.enum(["full", "partial", "extra", "advance"]),
  payment_mode: z.enum(["cash", "upi", "bank_transfer"]),
  payment_date: z.string().min(1, "Date is required"),
  notes: optionalText,
})

export type PaymentFormValues = z.infer<typeof paymentSchema>

export type PaymentTargetAccount = {
  finance_code: string
  customer_name: string
  installment_amount: number
  outstanding_balance: number
}

function defaultValues(amountRupees: number): PaymentFormValues {
  return {
    amount: amountRupees,
    payment_type: "full",
    payment_mode: "cash",
    payment_date: todayIso(),
    notes: null,
  }
}

export function PaymentFormDialog({
  open,
  onOpenChange,
  account,
  suggestedAmountPaise,
  onSubmit,
  submitting,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  account?: PaymentTargetAccount
  suggestedAmountPaise?: number
  onSubmit: (values: PaymentFormValues) => Promise<void>
  submitting: boolean
}) {
  // The suggested amount comes from the day's expected schedule, which can
  // exceed what's actually left on the account (e.g. an earlier unscheduled
  // payment already covered part of it) — so it's capped to the real
  // outstanding balance rather than shown as-is.
  const rawSuggestedAmountPaise =
    suggestedAmountPaise ?? account?.installment_amount ?? 0
  const amountPaise = account
    ? Math.max(0, Math.min(rawSuggestedAmountPaise, account.outstanding_balance))
    : rawSuggestedAmountPaise
  const amountRupees = amountPaise / 100

  const form = useForm<PaymentFormValues>({
    resolver: zodResolver(paymentSchema),
    defaultValues: defaultValues(amountRupees),
  })

  useEffect(() => {
    if (open) {
      form.reset(defaultValues(amountRupees))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, account, suggestedAmountPaise])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record payment</DialogTitle>
          <DialogDescription>
            {account ? (
              <>
                {account.customer_name} — {account.finance_code}. Outstanding:{" "}
                <span className={VALUE_TONE_CLASS.critical}>
                  {formatPaise(account.outstanding_balance)}
                </span>
                .
              </>
            ) : (
              "Record a collection against this finance account."
            )}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            className="grid gap-4"
            onSubmit={form.handleSubmit(async (values) => {
              await onSubmit(values)
            })}
          >
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Amount received (₹)</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="number"
                        step="0.01"
                        min="0"
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(e.target.valueAsNumber)
                        }
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="payment_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Date</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="payment_type"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Type</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="full">Full payment</SelectItem>
                        <SelectItem value="partial">
                          Partial payment
                        </SelectItem>
                        <SelectItem value="extra">Extra payment</SelectItem>
                        <SelectItem value="advance">
                          Advance payment
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="payment_mode"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Mode</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="cash">Cash</SelectItem>
                        <SelectItem value="upi">UPI</SelectItem>
                        <SelectItem value="bank_transfer">
                          Bank transfer
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Notes</FormLabel>
                  <FormControl>
                    <Textarea rows={2} {...field} value={field.value ?? ""} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                Record payment
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
