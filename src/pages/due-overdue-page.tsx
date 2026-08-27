import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import { openUrl } from "@tauri-apps/plugin-opener"
import { AlertTriangle, Bell, CalendarClock, Clock } from "lucide-react"
import { toast } from "sonner"

import type {
  DueOverdueSummary,
  MissedAccount,
  PaymentInput,
} from "@/lib/types"
import { todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_BADGE_VARIANT, VALUE_TONE_CLASS } from "@/lib/value-tone"
import { buildWhatsAppLink } from "@/lib/whatsapp"
import { PagePlaceholder } from "@/components/page-placeholder"
import { StatCard } from "@/components/stat-card"
import {
  PaymentFormDialog,
  type PaymentFormValues,
} from "@/components/payment-form-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

function severityTone(daysOverdue: number) {
  if (daysOverdue >= 8) return "critical" as const
  return "serious" as const
}

export function DueOverduePage() {
  const navigate = useNavigate()
  const [summary, setSummary] = useState<DueOverdueSummary | null>(null)
  const [paying, setPaying] = useState<MissedAccount | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)

  async function refresh() {
    try {
      const data = await invoke<DueOverdueSummary>("get_due_overdue", {
        date: todayIso(),
      })
      setSummary(data)
    } catch (err) {
      toast.error(`Could not load due/overdue: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function handlePaySubmit(values: PaymentFormValues) {
    if (!paying) return
    setSubmitting(true)
    try {
      const input: PaymentInput = {
        finance_account_id: paying.finance_account_id,
        payment_schedule_id: paying.oldest_schedule_id,
        amount: Math.round(values.amount * 100),
        payment_type: values.payment_type,
        payment_mode: values.payment_mode,
        payment_date: values.payment_date,
        notes: values.notes,
      }
      await invoke("create_payment", { input })
      toast.success("Payment recorded")
      setPaying(undefined)
      await refresh()
    } catch (err) {
      toast.error(`Could not record payment: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function sendReminder(account: MissedAccount) {
    if (!account.customer_phone) {
      toast.error("No phone number on file for this customer")
      return
    }
    const message = `Hi ${account.customer_name}, this is a reminder from Velan Finance that ${formatPaise(account.missed_amount)} is overdue on ${account.finance_code} (${account.missed_count} missed payment${account.missed_count > 1 ? "s" : ""}, ${account.days_overdue} day${account.days_overdue > 1 ? "s" : ""} overdue). Please arrange payment at your earliest convenience.`
    try {
      await openUrl(buildWhatsAppLink(account.customer_phone, message))
    } catch (err) {
      toast.error(`Could not open WhatsApp: ${err}`)
    }
  }

  if (summary === null) {
    return <p className="text-sm text-muted-foreground">Loading...</p>
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard
          label="Due today"
          value={String(summary.due_today_count)}
          icon={CalendarClock}
          tone="info"
        />
        <StatCard
          label="Pending today"
          value={String(summary.pending_today_count)}
          icon={Clock}
          tone="warning"
        />
        <StatCard
          label="1–3 days overdue"
          value={String(summary.overdue_1_3_count)}
          tone="critical"
        />
        <StatCard
          label="4–7 days overdue"
          value={String(summary.overdue_4_7_count)}
          tone="critical"
        />
        <StatCard
          label="8+ days overdue"
          value={String(summary.overdue_8_plus_count)}
          icon={AlertTriangle}
          tone="critical"
        />
        <StatCard
          label="Total overdue"
          value={String(summary.total_overdue_count)}
          icon={AlertTriangle}
          tone="critical"
        />
      </div>

      {summary.accounts.length === 0 ? (
        <PagePlaceholder
          icon={AlertTriangle}
          title="Nothing overdue"
          description="Every scheduled installment before today has been collected."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Finance</TableHead>
              <TableHead>Missed since</TableHead>
              <TableHead>Missed installments</TableHead>
              <TableHead>Missed amount</TableHead>
              <TableHead>Overdue by</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {summary.accounts.map((account) => (
              <TableRow key={account.finance_account_id}>
                <TableCell>
                  <button
                    type="button"
                    className="block font-medium hover:underline"
                    onClick={() =>
                      navigate(`/customers/${account.customer_id}`)
                    }
                  >
                    {account.customer_name}
                  </button>
                  <div className="text-xs text-muted-foreground">
                    {account.customer_phone ?? "—"}
                  </div>
                </TableCell>
                <TableCell>
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() =>
                      navigate(`/finance/${account.finance_account_id}`)
                    }
                  >
                    {account.finance_code}
                  </button>
                </TableCell>
                <TableCell>{account.oldest_due_date}</TableCell>
                <TableCell>{account.missed_count}</TableCell>
                <TableCell className={VALUE_TONE_CLASS.critical}>
                  {formatPaise(account.missed_amount)}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      VALUE_TONE_BADGE_VARIANT[severityTone(account.days_overdue)]
                    }
                  >
                    {account.days_overdue} day
                    {account.days_overdue > 1 ? "s" : ""}
                  </Badge>
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!account.customer_phone}
                    title={
                      account.customer_phone
                        ? undefined
                        : "No phone number on file"
                    }
                    onClick={() => sendReminder(account)}
                  >
                    <Bell className="size-4" />
                    Remind
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => setPaying(account)}
                  >
                    Pay
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <PaymentFormDialog
        open={!!paying}
        onOpenChange={(open) => {
          if (!open) setPaying(undefined)
        }}
        account={
          paying
            ? {
                finance_code: paying.finance_code,
                customer_name: paying.customer_name,
                installment_amount: paying.installment_amount,
                outstanding_balance: paying.outstanding_balance,
              }
            : undefined
        }
        suggestedAmountPaise={paying?.oldest_row_outstanding}
        onSubmit={handlePaySubmit}
        submitting={submitting}
      />
    </div>
  )
}
