import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Percent,
  Search,
} from "lucide-react"
import { toast } from "sonner"

import type {
  CollectionFrequency,
  PaymentInput,
  TodaysCollectionItem,
  TodaysCollectionSummary,
} from "@/lib/types"
import { formatDisplayDate, todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_CLASS } from "@/lib/value-tone"
import { PagePlaceholder } from "@/components/page-placeholder"
import { SearchInput } from "@/components/search-input"
import { StatCard } from "@/components/stat-card"
import {
  PaymentFormDialog,
  type PaymentFormValues,
} from "@/components/payment-form-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

type FrequencyFilter = "all" | CollectionFrequency

const FREQUENCY_LABEL: Record<FrequencyFilter, string> = {
  all: "All frequencies",
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
}

export function TodaysCollectionPage() {
  const navigate = useNavigate()
  const [summary, setSummary] = useState<TodaysCollectionSummary | null>(null)
  const [collecting, setCollecting] = useState<TodaysCollectionItem | undefined>(
    undefined
  )
  const [submitting, setSubmitting] = useState(false)
  const [search, setSearch] = useState("")
  const [viewDate, setViewDate] = useState(todayIso())
  const [frequencyFilter, setFrequencyFilter] = useState<FrequencyFilter>("all")

  const visibleItems = useMemo(() => {
    const query = search.trim().toLowerCase()
    const items = summary?.items ?? []
    return items.filter(
      (item) =>
        (frequencyFilter === "all" ||
          item.collection_frequency === frequencyFilter) &&
        (query.length === 0 ||
          item.customer_name.toLowerCase().includes(query) ||
          item.finance_code.toLowerCase().includes(query))
    )
  }, [summary, search, frequencyFilter])

  async function refresh() {
    try {
      const data = await invoke<TodaysCollectionSummary>(
        "get_todays_collection",
        { date: viewDate }
      )
      setSummary(data)
    } catch (err) {
      toast.error(`Could not load collection for ${viewDate}: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewDate])

  async function handleSubmit(values: PaymentFormValues) {
    if (!collecting) return
    setSubmitting(true)
    try {
      const input: PaymentInput = {
        finance_account_id: collecting.finance_account_id,
        payment_schedule_id: collecting.schedule_id,
        amount: Math.round(values.amount * 100),
        payment_type: values.payment_type,
        payment_mode: values.payment_mode,
        payment_date: values.payment_date,
        notes: values.notes,
      }
      await invoke("create_payment", { input })
      toast.success("Payment recorded")
      setCollecting(undefined)
      await refresh()
    } catch (err) {
      toast.error(`Could not record payment: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  if (summary === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Loading today's collection...
      </p>
    )
  }

  const displayDate = formatDisplayDate(summary.date)

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <p className="text-sm text-muted-foreground">
          {displayDate.toUpperCase()}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-2">
            <Label htmlFor="collection-date">Date</Label>
            <Input
              id="collection-date"
              type="date"
              value={viewDate}
              onChange={(e) => setViewDate(e.target.value)}
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setViewDate(todayIso())}
            disabled={viewDate === todayIso()}
          >
            Today
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Expected"
          value={formatPaise(summary.expected)}
          icon={CalendarClock}
          tone="info"
        />
        <StatCard
          label="Collected"
          value={formatPaise(summary.collected)}
          icon={CheckCircle2}
          tone="good"
        />
        <StatCard
          label="Pending"
          value={String(summary.pending_count)}
          icon={Clock}
          tone="warning"
        />
        <StatCard
          label="Progress"
          value={`${Math.round(summary.progress_percent)}%`}
          icon={Percent}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          placeholder="Search by customer name or finance ID"
          value={search}
          onChange={setSearch}
        />
        <Select
          value={frequencyFilter}
          onValueChange={(v) => setFrequencyFilter(v as FrequencyFilter)}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(FREQUENCY_LABEL).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {summary.items.length === 0 ? (
        <PagePlaceholder
          icon={CalendarClock}
          title="No collections are scheduled for this date"
          description="Once accounts have installments due on this date, they'll show up here."
        />
      ) : visibleItems.length === 0 ? (
        <PagePlaceholder
          icon={Search}
          title="No collections match your filters"
          description="Try a different customer name, finance ID, or frequency."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Finance ID</TableHead>
              <TableHead>Frequency</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Balance</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleItems.map((item) => {
              // "Paid" reflects whether a collection was made at all today,
              // not whether it fully covers the expected amount — a partial
              // collection still counts as done for due/no-due purposes.
              // Whether more can still be collected is tracked separately so
              // a partial payment doesn't lock out topping it up.
              const isPaid = item.collected_amount > 0
              const isFullyCollected =
                item.collected_amount >= item.expected_amount
              return (
                <TableRow key={item.schedule_id}>
                  <TableCell>
                    <button
                      type="button"
                      className="hover:underline"
                      onClick={() => navigate(`/customers/${item.customer_id}`)}
                    >
                      {item.customer_name}
                    </button>
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      className="hover:underline"
                      onClick={() =>
                        navigate(`/finance/${item.finance_account_id}`)
                      }
                    >
                      {item.finance_code}
                    </button>
                  </TableCell>
                  <TableCell className="capitalize">
                    {item.collection_frequency}
                  </TableCell>
                  <TableCell className={VALUE_TONE_CLASS.info}>
                    {formatPaise(item.expected_amount)}
                  </TableCell>
                  <TableCell
                    className={
                      item.outstanding_balance > 0
                        ? VALUE_TONE_CLASS.critical
                        : undefined
                    }
                  >
                    {formatPaise(item.outstanding_balance)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={isPaid ? "good" : "serious"}>
                      {isPaid ? "Paid" : "Pending"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant={isFullyCollected ? "ghost" : "default"}
                      size="sm"
                      disabled={isFullyCollected}
                      onClick={() => setCollecting(item)}
                    >
                      {isFullyCollected ? "Paid" : "Collect"}
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}

      <PaymentFormDialog
        open={!!collecting}
        onOpenChange={(open) => {
          if (!open) setCollecting(undefined)
        }}
        account={
          collecting
            ? {
                finance_code: collecting.finance_code,
                customer_name: collecting.customer_name,
                installment_amount: collecting.installment_amount,
                outstanding_balance: collecting.outstanding_balance,
              }
            : undefined
        }
        suggestedAmountPaise={
          collecting
            ? collecting.expected_amount - collecting.collected_amount
            : undefined
        }
        onSubmit={handleSubmit}
        submitting={submitting}
      />
    </div>
  )
}
