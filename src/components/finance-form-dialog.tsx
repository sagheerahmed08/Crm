import { useEffect } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { z } from "zod"

import type { CustomerListItem, FinanceAccount } from "@/lib/types"
import { todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { computeScheduleSummary, WEEKDAY_LABELS } from "@/lib/schedule"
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

const financeSchema = z
  .object({
    customer_id: z.number().int().positive("Select a customer"),
    principal_amount: z.number().positive("Enter the principal amount"),
    interest_amount: z.number().min(0, "Interest can't be negative"),
    collection_frequency: z.enum(["daily", "weekly", "monthly"]),
    collection_day: z.number().int().nullable(),
    collection_amount: z.number().positive("Enter a valid amount").nullable(),
    start_date: z.string().min(1, "Start date is required"),
    expected_completion_date: z
      .string()
      .min(1, "Expected completion date is required"),
    notes: optionalText,
  })
  .superRefine((values, ctx) => {
    if (values.collection_frequency !== "daily" && values.collection_day === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["collection_day"],
        message:
          values.collection_frequency === "weekly"
            ? "Choose which day of the week to collect"
            : "Choose which date of the month to collect",
      })
    }
    if (
      values.start_date &&
      values.expected_completion_date &&
      values.expected_completion_date < values.start_date
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expected_completion_date"],
        message: "Must be on or after the start date",
      })
    }
  })

export type FinanceFormValues = z.infer<typeof financeSchema>

function toFormValues(
  account?: FinanceAccount,
  defaultCustomerId?: number
): FinanceFormValues {
  return {
    customer_id: account?.customer_id ?? defaultCustomerId ?? 0,
    principal_amount: account ? account.principal_amount / 100 : 0,
    interest_amount: account ? account.interest_amount / 100 : 0,
    collection_frequency: account?.collection_frequency ?? "daily",
    collection_day: account?.collection_day ?? null,
    // Not its own stored field — prefilled from the account's current
    // installment amount so editing shows what's actually in effect, and
    // resubmitting unchanged doesn't alter the schedule.
    collection_amount: account ? account.installment_amount / 100 : null,
    start_date:
      account?.start_date ?? todayIso(),
    expected_completion_date: account?.expected_completion_date ?? "",
    notes: account?.notes ?? null,
  }
}

function toPaise(rupees: number): number {
  return Math.round((rupees || 0) * 100)
}

export function FinanceFormDialog({
  open,
  onOpenChange,
  account,
  customers,
  defaultCustomerId,
  onSubmit,
  submitting,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  account?: FinanceAccount
  customers: CustomerListItem[]
  defaultCustomerId?: number
  onSubmit: (values: FinanceFormValues) => Promise<void>
  submitting: boolean
}) {
  const form = useForm<FinanceFormValues>({
    resolver: zodResolver(financeSchema),
    defaultValues: toFormValues(account, defaultCustomerId),
  })

  useEffect(() => {
    if (open) {
      form.reset(toFormValues(account, defaultCustomerId))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, account, defaultCustomerId])

  const frequency = form.watch("collection_frequency")
  const principal = form.watch("principal_amount")
  const interest = form.watch("interest_amount")
  const collectionDay = form.watch("collection_day")
  const collectionAmount = form.watch("collection_amount")
  const startDate = form.watch("start_date")
  const expectedCompletionDate = form.watch("expected_completion_date")

  // Interest is collected upfront and excluded from the payment schedule —
  // the schedule preview is sized off principal only.
  const summary = computeScheduleSummary(
    startDate,
    expectedCompletionDate,
    frequency,
    collectionDay,
    toPaise(principal),
    collectionAmount ? toPaise(collectionAmount) : null
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {account ? "Edit finance account" : "New finance account"}
          </DialogTitle>
          <DialogDescription>
            {account
              ? `Update details for ${account.finance_code}.`
              : "Set up a new finance account for a customer."}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            className="grid gap-4"
            onSubmit={form.handleSubmit(async (values) => {
              await onSubmit(values)
            })}
          >
            <FormField
              control={form.control}
              name="customer_id"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Customer</FormLabel>
                  <Select
                    onValueChange={(v) => field.onChange(Number(v))}
                    value={field.value ? String(field.value) : undefined}
                    disabled={!!account}
                  >
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select a customer" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {customers.map((c) => (
                        <SelectItem key={c.id} value={String(c.id)}>
                          {c.name} ({c.customer_code})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="principal_amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Principal (₹)</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="number"
                        step="0.01"
                        min="0"
                        value={field.value ?? 0}
                        onChange={(e) => field.onChange(e.target.valueAsNumber)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="interest_amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Interest (₹)</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="number"
                        step="0.01"
                        min="0"
                        value={field.value ?? 0}
                        onChange={(e) => field.onChange(e.target.valueAsNumber)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="collection_frequency"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Collection frequency</FormLabel>
                    <Select
                      onValueChange={(v) => {
                        field.onChange(v)
                        if (v === "daily") {
                          form.setValue("collection_day", null)
                        } else if (form.getValues("collection_day") === null) {
                          form.setValue(
                            "collection_day",
                            v === "weekly" ? 0 : 1
                          )
                        }
                      }}
                      value={field.value}
                    >
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="daily">Daily</SelectItem>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="monthly">Monthly</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {frequency === "weekly" && (
                <FormField
                  control={form.control}
                  name="collection_day"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Day to collect</FormLabel>
                      <Select
                        onValueChange={(v) => field.onChange(Number(v))}
                        value={field.value !== null ? String(field.value) : undefined}
                      >
                        <FormControl>
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Choose a day" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {WEEKDAY_LABELS.map((label, index) => (
                            <SelectItem key={label} value={String(index)}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              {frequency === "monthly" && (
                <FormField
                  control={form.control}
                  name="collection_day"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Date of month to collect</FormLabel>
                      <Select
                        onValueChange={(v) => field.onChange(Number(v))}
                        value={field.value !== null ? String(field.value) : undefined}
                      >
                        <FormControl>
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Choose a date" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                            <SelectItem key={day} value={String(day)}>
                              {day}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </div>

            <FormField
              control={form.control}
              name="collection_amount"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Collection amount (₹, optional)</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="Leave blank to divide evenly, e.g. 100"
                      value={field.value ?? ""}
                      onChange={(e) =>
                        field.onChange(
                          e.target.value === "" ? null : e.target.valueAsNumber
                        )
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="start_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Start date</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="expected_completion_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Expected completion</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} value={field.value ?? ""} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {summary && (
              <p className="text-sm text-muted-foreground">
                → {summary.count} payment{summary.count === 1 ? "" : "s"} of{" "}
                {formatPaise(summary.installmentPaise)} each
              </p>
            )}
            {interest > 0 && (
              <p className="text-xs text-yellow-600">
                Interest of {formatPaise(toPaise(interest))} is collected
                upfront and excluded from the payment schedule above.
              </p>
            )}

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
                {account ? "Save changes" : "Create finance account"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
