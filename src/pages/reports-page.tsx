import { useEffect, useMemo, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Download, Printer } from "lucide-react"
import { toast } from "sonner"

import type {
  CustomerListItem,
  FinanceAccountListItem,
  LedgerEntry,
  TodaysCollectionSummary,
} from "@/lib/types"
import { toLocalIsoDate, todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { exportRowsToXlsx } from "@/lib/export"
import {
  VALUE_TONE_CLASS,
  toneForSignedAmount,
  type ValueTone,
} from "@/lib/value-tone"
import { PagePlaceholder } from "@/components/page-placeholder"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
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

type Row = Record<string, string | number | null>

type Column = {
  key: string
  label: string
  money?: boolean
  /** Fixed tone for every row in this column (e.g. "Outstanding" is always
   * warning). Use `toneForRow` instead when the tone depends on the row's
   * own value, like a signed ledger amount. */
  tone?: ValueTone
  toneForRow?: (value: number) => ValueTone
}

type ReportKey =
  | "todays_collection"
  | "daily_collection"
  | "weekly_collection"
  | "monthly_collection"
  | "date_range_collection"
  | "customer_statement"
  | "finance_statement"
  | "outstanding"
  | "overdue"
  | "completed_finance"
  | "interest_profit"
  | "cash_vs_upi"
  | "payment_history"

const REPORT_LABELS: Record<ReportKey, string> = {
  todays_collection: "Today's Collection",
  daily_collection: "Daily Collection",
  weekly_collection: "Weekly Collection",
  monthly_collection: "Monthly Collection",
  date_range_collection: "Date-range Collection",
  customer_statement: "Customer Statement",
  finance_statement: "Finance Statement",
  outstanding: "Outstanding Report",
  overdue: "Overdue Report",
  completed_finance: "Completed Finance",
  interest_profit: "Interest / Profit Report",
  cash_vs_upi: "Cash vs UPI",
  payment_history: "Payment History",
}

function daysAgoIso(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return toLocalIsoDate(d)
}

const ledgerColumns: Column[] = [
  { key: "payment_code", label: "Payment" },
  { key: "payment_date", label: "Date" },
  { key: "customer_name", label: "Customer" },
  { key: "finance_code", label: "Finance" },
  {
    key: "previous_balance",
    label: "Previous balance",
    money: true,
    tone: "warning",
  },
  { key: "amount", label: "Received", money: true, toneForRow: toneForSignedAmount },
  {
    key: "new_balance",
    label: "New balance",
    money: true,
    toneForRow: (value) => (value > 0 ? "critical" : "neutral"),
  },
  { key: "payment_mode", label: "Mode" },
]

function ledgerToRows(entries: LedgerEntry[]): Row[] {
  return entries.map((e) => ({
    payment_code: e.payment_code,
    payment_date: e.payment_date,
    customer_name: e.customer_name,
    finance_code: e.finance_code,
    previous_balance: e.previous_balance,
    amount: e.amount,
    new_balance: e.new_balance,
    payment_mode: e.payment_mode,
  }))
}

export function ReportsPage() {
  const [reportKey, setReportKey] = useState<ReportKey>("todays_collection")
  const [collectionDate, setCollectionDate] = useState(todayIso())
  const [startDate, setStartDate] = useState(daysAgoIso(30))
  const [endDate, setEndDate] = useState(todayIso())
  const [customerId, setCustomerId] = useState<number | undefined>(undefined)
  const [financeAccountId, setFinanceAccountId] = useState<number | undefined>(
    undefined
  )
  const [customers, setCustomers] = useState<CustomerListItem[]>([])
  const [financeAccounts, setFinanceAccounts] = useState<
    FinanceAccountListItem[]
  >([])
  const [rows, setRows] = useState<Row[] | null>(null)
  const [columns, setColumns] = useState<Column[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    invoke<CustomerListItem[]>("list_customers").then(setCustomers)
    invoke<FinanceAccountListItem[]>("list_finance_accounts", {
      customerId: null,
    }).then(setFinanceAccounts)
  }, [])

  const needsCollectionDate = reportKey === "todays_collection"
  const needsDateRange = [
    "daily_collection",
    "weekly_collection",
    "monthly_collection",
    "date_range_collection",
    "cash_vs_upi",
  ].includes(reportKey)
  const needsCustomer = reportKey === "customer_statement"
  const needsFinance = reportKey === "finance_statement"

  async function runReport() {
    setLoading(true)
    try {
      switch (reportKey) {
        case "todays_collection": {
          const summary = await invoke<TodaysCollectionSummary>(
            "get_todays_collection",
            { date: collectionDate }
          )
          setColumns([
            { key: "customer_name", label: "Customer" },
            { key: "finance_code", label: "Finance" },
            {
              key: "total_payable",
              label: "Total payable",
              money: true,
              tone: "info",
            },
            {
              key: "expected_amount",
              label: "Expected",
              money: true,
              tone: "info",
            },
            {
              key: "previous_balance",
              label: "Previous balance",
              money: true,
              tone: "warning",
            },
            {
              key: "received_amount",
              label: "Received",
              money: true,
              tone: "good",
            },
            {
              key: "new_balance",
              label: "New balance",
              money: true,
              toneForRow: (value) => (value > 0 ? "critical" : "neutral"),
            },
          ])
          setRows(
            summary.items.map((i) => ({
              customer_name: i.customer_name,
              finance_code: i.finance_code,
              total_payable: i.total_payable,
              expected_amount: i.expected_amount,
              previous_balance: i.outstanding_balance + i.collected_amount,
              received_amount: i.collected_amount,
              new_balance: i.outstanding_balance,
            }))
          )
          break
        }
        case "daily_collection":
        case "weekly_collection":
        case "monthly_collection":
        case "date_range_collection": {
          const groupBy =
            reportKey === "weekly_collection"
              ? "week"
              : reportKey === "monthly_collection"
                ? "month"
                : "day"
          const data = await invoke<{ period: string; amount: number }[]>(
            "get_collection_report",
            { startDate, endDate, groupBy }
          )
          setColumns([
            { key: "period", label: "Period" },
            { key: "amount", label: "Collected", money: true, tone: "good" },
          ])
          setRows(data)
          break
        }
        case "customer_statement": {
          if (!customerId) {
            setRows([])
            setColumns(ledgerColumns)
            break
          }
          const data = await invoke<LedgerEntry[]>("list_ledger", {
            financeAccountId: null,
            customerId,
          })
          setColumns(ledgerColumns)
          setRows(ledgerToRows(data))
          break
        }
        case "finance_statement": {
          if (!financeAccountId) {
            setRows([])
            setColumns(ledgerColumns)
            break
          }
          const data = await invoke<LedgerEntry[]>("list_ledger", {
            financeAccountId,
            customerId: null,
          })
          setColumns(ledgerColumns)
          setRows(ledgerToRows(data))
          break
        }
        case "outstanding": {
          setColumns([
            { key: "finance_code", label: "Finance" },
            { key: "customer_name", label: "Customer" },
            {
              key: "total_payable",
              label: "Total payable",
              money: true,
              tone: "info",
            },
            {
              key: "amount_collected",
              label: "Collected",
              money: true,
              tone: "good",
            },
            {
              key: "outstanding_balance",
              label: "Outstanding",
              money: true,
              tone: "critical",
            },
          ])
          setRows(
            financeAccounts
              .filter((a) => a.outstanding_balance > 0)
              .map((a) => ({
                finance_code: a.finance_code,
                customer_name: a.customer_name,
                total_payable: a.total_payable,
                amount_collected: a.amount_collected,
                outstanding_balance: a.outstanding_balance,
              }))
          )
          break
        }
        case "overdue": {
          const data = await invoke<{
            accounts: {
              customer_name: string
              finance_code: string
              oldest_due_date: string
              missed_count: number
              missed_amount: number
              days_overdue: number
            }[]
          }>("get_due_overdue", { date: todayIso() })
          setColumns([
            { key: "customer_name", label: "Customer" },
            { key: "finance_code", label: "Finance" },
            { key: "oldest_due_date", label: "Missed since" },
            { key: "missed_count", label: "Missed installments" },
            {
              key: "missed_amount",
              label: "Missed amount",
              money: true,
              tone: "critical",
            },
            { key: "days_overdue", label: "Days overdue" },
          ])
          setRows(data.accounts)
          break
        }
        case "completed_finance": {
          const data = await invoke<
            {
              finance_code: string
              customer_name: string
              principal_amount: number
              interest_amount: number
              total_payable: number
              completed_at: string
            }[]
          >("list_completed_finance")
          setColumns([
            { key: "finance_code", label: "Finance" },
            { key: "customer_name", label: "Customer" },
            {
              key: "principal_amount",
              label: "Principal",
              money: true,
              tone: "info",
            },
            { key: "interest_amount", label: "Interest", money: true },
            {
              key: "total_payable",
              label: "Total paid",
              money: true,
              tone: "good",
            },
            { key: "completed_at", label: "Completed at" },
          ])
          setRows(data)
          break
        }
        case "interest_profit": {
          const data = await invoke<
            {
              finance_code: string
              customer_name: string
              principal_amount: number
              interest_amount: number
              amount_collected: number
              status: string
            }[]
          >("get_interest_profit_report")
          setColumns([
            { key: "finance_code", label: "Finance" },
            { key: "customer_name", label: "Customer" },
            {
              key: "principal_amount",
              label: "Principal",
              money: true,
              tone: "info",
            },
            { key: "interest_amount", label: "Interest", money: true },
            {
              key: "amount_collected",
              label: "Collected",
              money: true,
              tone: "good",
            },
            { key: "status", label: "Status" },
          ])
          setRows(data)
          break
        }
        case "cash_vs_upi": {
          const data = await invoke<
            { payment_mode: string; amount: number; count: number }[]
          >("get_cash_vs_upi_report", { startDate, endDate })
          setColumns([
            { key: "payment_mode", label: "Mode" },
            { key: "amount", label: "Amount", money: true, tone: "good" },
            { key: "count", label: "Payments" },
          ])
          setRows(data)
          break
        }
        case "payment_history": {
          const data = await invoke<LedgerEntry[]>("list_ledger", {
            financeAccountId: null,
            customerId: null,
          })
          setColumns(ledgerColumns)
          setRows(ledgerToRows(data))
          break
        }
      }
    } catch (err) {
      toast.error(`Could not load report: ${err}`)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    runReport()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    reportKey,
    collectionDate,
    startDate,
    endDate,
    customerId,
    financeAccountId,
    financeAccounts,
  ])

  function handleExportXlsx() {
    if (!rows || rows.length === 0) return
    // Money columns are already flagged for display; dates are recognized by
    // their ISO value, so both land in the workbook as real numbers and
    // dates rather than as text Excel can't sum or sort.
    const exportColumns = columns.map((c) => ({
      key: c.key,
      label: c.label,
      kind: c.money
        ? ("number" as const)
        : rows.some((row) => typeof row[c.key] === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(row[c.key] as string))
          ? ("date" as const)
          : ("text" as const),
    }))
    const exportRows = rows.map((row) => {
      const out: Row = { ...row }
      for (const col of columns) {
        if (col.money && typeof row[col.key] === "number") {
          out[col.key] = (row[col.key] as number) / 100
        }
      }
      return out
    })
    exportRowsToXlsx(REPORT_LABELS[reportKey], exportColumns, exportRows)
  }

  const reportTitle = useMemo(() => REPORT_LABELS[reportKey], [reportKey])

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 py-4">
          <div className="grid gap-2">
            <Label>Report</Label>
            <Select
              value={reportKey}
              onValueChange={(v) => setReportKey(v as ReportKey)}
            >
              <SelectTrigger className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(REPORT_LABELS).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {needsCollectionDate && (
            <div className="grid gap-2">
              <Label>Date</Label>
              <Input
                type="date"
                value={collectionDate}
                onChange={(e) => setCollectionDate(e.target.value)}
              />
            </div>
          )}

          {needsDateRange && (
            <>
              <div className="grid gap-2">
                <Label>From</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label>To</Label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
            </>
          )}

          {needsCustomer && (
            <div className="grid gap-2">
              <Label>Customer</Label>
              <Select
                value={customerId ? String(customerId) : undefined}
                onValueChange={(v) => setCustomerId(Number(v))}
              >
                <SelectTrigger className="w-56">
                  <SelectValue placeholder="Select a customer" />
                </SelectTrigger>
                <SelectContent>
                  {customers.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name} ({c.customer_code})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {needsFinance && (
            <div className="grid gap-2">
              <Label>Finance account</Label>
              <Select
                value={financeAccountId ? String(financeAccountId) : undefined}
                onValueChange={(v) => setFinanceAccountId(Number(v))}
              >
                <SelectTrigger className="w-56">
                  <SelectValue placeholder="Select a finance account" />
                </SelectTrigger>
                <SelectContent>
                  {financeAccounts.map((a) => (
                    <SelectItem key={a.id} value={String(a.id)}>
                      {a.finance_code} — {a.customer_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="ml-auto flex gap-2">
            <Button
              variant="outline"
              onClick={handleExportXlsx}
              disabled={!rows || rows.length === 0}
            >
              <Download className="size-4" />
              Export Excel
            </Button>
            <Button
              variant="outline"
              onClick={() => window.print()}
              disabled={!rows || rows.length === 0}
            >
              <Printer className="size-4" />
              Print
            </Button>
          </div>
        </CardContent>
      </Card>

      {loading || rows === null ? (
        <p className="text-sm text-muted-foreground">Loading report...</p>
      ) : rows.length === 0 ? (
        <PagePlaceholder
          icon={Download}
          title="No data for this report"
          description={
            needsCustomer && !customerId
              ? "Select a customer to view their statement."
              : needsFinance && !financeAccountId
                ? "Select a finance account to view its statement."
                : "Try a different date range or filter."
          }
        />
      ) : (
        <div className="print-area flex min-h-0 flex-1 flex-col overflow-hidden">
          <p className="mb-2 hidden text-sm font-medium print:block">
            {reportTitle}
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                {columns.map((c) => (
                  <TableHead key={c.key}>{c.label}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, i) => (
                <TableRow key={i}>
                  {columns.map((c) => {
                    const numericValue = Number(row[c.key] ?? 0)
                    const tone = c.toneForRow
                      ? c.toneForRow(numericValue)
                      : c.tone ?? "neutral"
                    return (
                      <TableCell
                        key={c.key}
                        className={c.money ? VALUE_TONE_CLASS[tone] : undefined}
                      >
                        {c.money
                          ? formatPaise(numericValue)
                          : String(row[c.key] ?? "")}
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
