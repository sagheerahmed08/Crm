import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Download,
  FileSpreadsheet,
  Landmark,
  Plus,
  Search,
} from "lucide-react"
import { toast } from "sonner"

import type {
  CustomerListItem,
  FinanceAccount,
  FinanceAccountListItem,
  FinanceAccountInput,
  FinancePeriod,
  FinancePeriodRow,
  PaymentInput,
} from "@/lib/types"
import { todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { exportRowsToXlsx } from "@/lib/export"
import { exportFinanceAccounts } from "@/lib/entity-exports"
import { VALUE_TONE_CLASS } from "@/lib/value-tone"
import { PagePlaceholder } from "@/components/page-placeholder"
import {
  FinanceFormDialog,
  type FinanceFormValues,
} from "@/components/finance-form-dialog"
import {
  PaymentFormDialog,
  type PaymentFormValues,
  type PaymentTargetAccount,
} from "@/components/payment-form-dialog"
import { ImportWizardDialog } from "@/components/import-wizard-dialog"
import { SearchInput } from "@/components/search-input"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

type FinanceTab = "all" | FinancePeriod
type SortDirection = "asc" | "desc"
type PayingAccount = PaymentTargetAccount & { id: number }

const PERIOD_LABEL: Record<FinancePeriod, string> = {
  day: "Today",
  week: "This week",
  month: "This month",
}

const PERIOD_FREQUENCY_LABEL: Record<FinancePeriod, string> = {
  day: "daily",
  week: "weekly",
  month: "monthly",
}

const statusVariant: Record<string, "default" | "secondary" | "destructive"> = {
  active: "default",
  completed: "secondary",
  overdue: "destructive",
  closed: "secondary",
}

function toPaise(rupees: number): number {
  return Math.round(rupees * 100)
}

// Interest is collected upfront at issuance and excluded from Total
// payable/Outstanding — the IT column shows it purely for reference, in its
// own color so it never reads as part of what's still collectable.
const INTEREST_CLASS = "text-yellow-600"

export function FinancePage() {
  const navigate = useNavigate()
  const [accounts, setAccounts] = useState<FinanceAccountListItem[] | null>(
    null
  )
  const [customers, setCustomers] = useState<CustomerListItem[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<FinanceAccount | undefined>(
    undefined
  )
  const [submitting, setSubmitting] = useState(false)
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false)
  const [payingAccount, setPayingAccount] = useState<
    PayingAccount | undefined
  >(undefined)
  const [recordingPayment, setRecordingPayment] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<FinanceTab>("all")
  const [periodRows, setPeriodRows] = useState<FinancePeriodRow[] | null>(null)
  const [periodLoading, setPeriodLoading] = useState(false)
  const [search, setSearch] = useState("")
  const [statusSort, setStatusSort] = useState<SortDirection | null>(null)

  async function loadPeriod(period: FinancePeriod) {
    setPeriodLoading(true)
    try {
      const rows = await invoke<FinancePeriodRow[]>(
        "get_finance_period_summary",
        { period, date: todayIso() }
      )
      setPeriodRows(rows)
    } catch (err) {
      toast.error(`Could not load ${PERIOD_LABEL[period].toLowerCase()}'s summary: ${err}`)
    } finally {
      setPeriodLoading(false)
    }
  }

  async function refresh() {
    try {
      const [accountRows, customerRows] = await Promise.all([
        invoke<FinanceAccountListItem[]>("list_finance_accounts", {
          customerId: null,
        }),
        invoke<CustomerListItem[]>("list_customers"),
      ])
      setAccounts(accountRows)
      setCustomers(customerRows)
      if (activeTab !== "all") {
        await loadPeriod(activeTab)
      }
    } catch (err) {
      toast.error(`Could not load finance accounts: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleTabChange(value: string) {
    const tab = value as FinanceTab
    setActiveTab(tab)
    if (tab !== "all") {
      loadPeriod(tab)
    }
  }

  function openCreate() {
    setEditing(undefined)
    setDialogOpen(true)
  }

  async function openEdit(id: number) {
    try {
      const account = await invoke<FinanceAccount>("get_finance_account", {
        id,
      })
      setEditing(account)
      setDialogOpen(true)
    } catch (err) {
      toast.error(`Could not load finance account: ${err}`)
    }
  }

  async function handleSubmit(values: FinanceFormValues) {
    setSubmitting(true)
    try {
      const input: FinanceAccountInput = {
        customer_id: values.customer_id,
        principal_amount: toPaise(values.principal_amount),
        interest_amount: toPaise(values.interest_amount),
        collection_frequency: values.collection_frequency,
        collection_day: values.collection_day,
        collection_amount: values.collection_amount
          ? toPaise(values.collection_amount)
          : null,
        start_date: values.start_date,
        expected_completion_date: values.expected_completion_date,
        notes: values.notes,
      }

      if (editing) {
        await invoke("update_finance_account", { id: editing.id, input })
        toast.success("Finance account updated")
      } else {
        await invoke("create_finance_account", { input })
        toast.success("Finance account created")
      }
      setDialogOpen(false)
      await refresh()
    } catch (err) {
      toast.error(`Could not save finance account: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  function openRecordPayment(account: PayingAccount) {
    setPayingAccount(account)
    setPaymentDialogOpen(true)
  }

  async function handleRecordPayment(values: PaymentFormValues) {
    if (!payingAccount) return
    setRecordingPayment(true)
    try {
      const input: PaymentInput = {
        finance_account_id: payingAccount.id,
        payment_schedule_id: null,
        amount: toPaise(values.amount),
        payment_type: values.payment_type,
        payment_mode: values.payment_mode,
        payment_date: values.payment_date,
        notes: values.notes,
      }
      await invoke("create_payment", { input })
      toast.success("Payment recorded")
      setPaymentDialogOpen(false)
      await refresh()
    } catch (err) {
      toast.error(`Could not record payment: ${err}`)
    } finally {
      setRecordingPayment(false)
    }
  }

  if (accounts === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Loading finance accounts...
      </p>
    )
  }

  const noCustomers = customers.length === 0

  function filterAndSortByStatus<
    T extends { finance_code: string; customer_name: string; status: string },
  >(rows: T[]): T[] {
    const query = search.trim().toLowerCase()
    const filtered = rows.filter(
      (row) =>
        query.length === 0 ||
        row.finance_code.toLowerCase().includes(query) ||
        row.customer_name.toLowerCase().includes(query)
    )

    if (!statusSort) return filtered

    const sorted = [...filtered].sort((a, b) => a.status.localeCompare(b.status))
    return statusSort === "asc" ? sorted : sorted.reverse()
  }

  function toggleStatusSort() {
    setStatusSort((current) =>
      current === null ? "asc" : current === "asc" ? "desc" : null
    )
  }

  const StatusSortIcon =
    statusSort === "asc" ? ArrowUp : statusSort === "desc" ? ArrowDown : ArrowUpDown

  function StatusHeader() {
    return (
      <TableHead>
        <button
          type="button"
          className="flex items-center gap-1 hover:text-foreground"
          onClick={toggleStatusSort}
        >
          Status
          <StatusSortIcon className="size-3.5" />
        </button>
      </TableHead>
    )
  }

  function renderPeriodTable(period: FinancePeriod) {
    if (periodLoading || periodRows === null) {
      return <p className="text-sm text-muted-foreground">Loading...</p>
    }
    if (periodRows.length === 0) {
      return (
        <PagePlaceholder
          icon={Landmark}
          title={`No ${PERIOD_FREQUENCY_LABEL[period]} accounts yet`}
          description={`Accounts on a ${PERIOD_FREQUENCY_LABEL[period]} repayment schedule will appear here.`}
        />
      )
    }
    const visibleRows = filterAndSortByStatus(periodRows)
    if (visibleRows.length === 0) {
      return (
        <PagePlaceholder
          icon={Search}
          title="No accounts match your search"
          description="Try a different account code or customer name."
        />
      )
    }
    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Account</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Frequency</TableHead>
            <TableHead>Installments</TableHead>
            <TableHead>Total payable</TableHead>
            <TableHead>IT</TableHead>
            <TableHead>Collected</TableHead>
            <TableHead>{PERIOD_LABEL[period]}'s collected</TableHead>
            <TableHead>Outstanding</TableHead>
            <StatusHeader />
            <TableHead className="text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.map((row) => (
            <TableRow key={row.finance_account_id}>
              <TableCell className="font-medium">
                <button
                  type="button"
                  className="hover:underline"
                  onClick={() => navigate(`/finance/${row.finance_account_id}`)}
                >
                  {row.finance_code}
                </button>
              </TableCell>
              <TableCell>{row.customer_name}</TableCell>
              <TableCell className="capitalize">
                {row.collection_frequency}
              </TableCell>
              <TableCell>{row.payment_count}</TableCell>
              <TableCell className={VALUE_TONE_CLASS.info}>
                {formatPaise(row.total_payable)}
              </TableCell>
              <TableCell className={INTEREST_CLASS}>
                {formatPaise(row.interest_amount)}
              </TableCell>
              <TableCell className={VALUE_TONE_CLASS.good}>
                {formatPaise(row.total_payable - row.outstanding_balance)}
              </TableCell>
              <TableCell
                className={
                  row.period_collected > 0 ? VALUE_TONE_CLASS.good : undefined
                }
              >
                {formatPaise(row.period_collected)}
              </TableCell>
              <TableCell className={VALUE_TONE_CLASS.critical}>
                {formatPaise(row.outstanding_balance)}
              </TableCell>
              <TableCell>
                <Badge variant={statusVariant[row.status] ?? "default"}>
                  {row.status}
                </Badge>
              </TableCell>
              <TableCell className="text-right">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={row.status !== "active"}
                  onClick={() =>
                    openRecordPayment({ ...row, id: row.finance_account_id })
                  }
                >
                  Record payment
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openEdit(row.finance_account_id)}
                >
                  Edit
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    )
  }

  const visibleAccounts = filterAndSortByStatus(accounts)

  function handleExportXlsx() {
    // The All tab exports the accounts themselves, in exactly the columns
    // the finance import reads back — the customer goes out as their code
    // so re-importing resolves to the same customer even if two share a
    // name. The period tabs below are collection summaries, not account
    // records, so they keep their own report columns.
    if (activeTab === "all") {
      exportFinanceAccounts(visibleAccounts)
      return
    }

    const visibleRows = filterAndSortByStatus(periodRows ?? [])
    exportRowsToXlsx(
      `finance-accounts-${activeTab}`,
      [
        { key: "finance_code", label: "Account" },
        { key: "customer_name", label: "Customer" },
        { key: "collection_frequency", label: "Frequency" },
        { key: "payment_count", label: "Installments" },
        { key: "total_payable", label: "Total payable" },
        { key: "interest_amount", label: "IT" },
        { key: "amount_collected", label: "Collected" },
        {
          key: "period_collected",
          label: `${PERIOD_LABEL[activeTab]}'s collected`,
        },
        { key: "outstanding_balance", label: "Outstanding" },
        { key: "status", label: "Status" },
      ],
      visibleRows.map((r) => ({
        finance_code: r.finance_code,
        customer_name: r.customer_name,
        collection_frequency: r.collection_frequency,
        payment_count: r.payment_count,
        total_payable: r.total_payable / 100,
        interest_amount: r.interest_amount / 100,
        amount_collected: (r.total_payable - r.outstanding_balance) / 100,
        period_collected: r.period_collected / 100,
        outstanding_balance: r.outstanding_balance / 100,
        status: r.status,
      }))
    )
  }

  const exportDisabled =
    activeTab === "all"
      ? visibleAccounts.length === 0
      : (periodRows ?? []).length === 0

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex items-center justify-between gap-2">
        <SearchInput
          placeholder="Search by account code or customer name"
          value={search}
          onChange={setSearch}
          disabled={noCustomers}
        />
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={handleExportXlsx}
            disabled={noCustomers || exportDisabled}
          >
            <Download className="size-4" />
            Export Excel
          </Button>
          <Button
            variant="outline"
            onClick={() => setImportOpen(true)}
            disabled={noCustomers}
          >
            <FileSpreadsheet className="size-4" />
            Import from Excel
          </Button>
          <Button onClick={openCreate} disabled={noCustomers}>
            <Plus className="size-4" />
            New finance account
          </Button>
        </div>
      </div>

      {noCustomers ? (
        <PagePlaceholder
          icon={Landmark}
          title="Add a customer first"
          description="Finance accounts belong to a customer — add a customer before creating one."
        />
      ) : accounts.length === 0 ? (
        <PagePlaceholder
          icon={Landmark}
          title="No finance accounts yet"
          description="Create the first finance account to start tracking collections."
        />
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={handleTabChange}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <TabsList>
            <TabsTrigger value="all">All accounts</TabsTrigger>
            <TabsTrigger value="day">Daily accounts</TabsTrigger>
            <TabsTrigger value="week">Weekly accounts</TabsTrigger>
            <TabsTrigger value="month">Monthly accounts</TabsTrigger>
          </TabsList>

          <TabsContent
            value="all"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {visibleAccounts.length === 0 ? (
              <PagePlaceholder
                icon={Search}
                title="No accounts match your search"
                description="Try a different account code or customer name."
              />
            ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Frequency</TableHead>
                  <TableHead>Installments</TableHead>
                  <TableHead>Total payable</TableHead>
                  <TableHead>IT</TableHead>
                  <TableHead>Collected</TableHead>
                  <TableHead>Outstanding</TableHead>
                  <StatusHeader />
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleAccounts.map((account) => (
                  <TableRow key={account.id}>
                    <TableCell>
                      <button
                        type="button"
                        className="font-medium hover:underline"
                        onClick={() => navigate(`/finance/${account.id}`)}
                      >
                        {account.finance_code}
                      </button>
                      <div className="text-xs text-muted-foreground">
                        since {account.start_date}
                      </div>
                    </TableCell>
                    <TableCell>{account.customer_name}</TableCell>
                    <TableCell className="capitalize">
                      {account.collection_frequency}
                    </TableCell>
                    <TableCell>{account.payment_count}</TableCell>
                    <TableCell className={VALUE_TONE_CLASS.info}>
                      {formatPaise(account.total_payable)}
                    </TableCell>
                    <TableCell className={INTEREST_CLASS}>
                      {formatPaise(account.interest_amount)}
                    </TableCell>
                    <TableCell className={VALUE_TONE_CLASS.good}>
                      {formatPaise(account.amount_collected)}
                    </TableCell>
                    <TableCell className={VALUE_TONE_CLASS.critical}>
                      {formatPaise(account.outstanding_balance)}
                    </TableCell>
                    <TableCell>
                      <Badge variant={statusVariant[account.status] ?? "default"}>
                        {account.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={account.status !== "active"}
                        onClick={() => openRecordPayment(account)}
                      >
                        Record payment
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => openEdit(account.id)}
                      >
                        Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            )}
          </TabsContent>

          <TabsContent
            value="day"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {renderPeriodTable("day")}
          </TabsContent>
          <TabsContent
            value="week"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {renderPeriodTable("week")}
          </TabsContent>
          <TabsContent
            value="month"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {renderPeriodTable("month")}
          </TabsContent>
        </Tabs>
      )}

      <FinanceFormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        account={editing}
        customers={customers}
        onSubmit={handleSubmit}
        submitting={submitting}
      />

      <PaymentFormDialog
        open={paymentDialogOpen}
        onOpenChange={setPaymentDialogOpen}
        account={payingAccount}
        onSubmit={handleRecordPayment}
        submitting={recordingPayment}
      />

      <ImportWizardDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        target="finance"
        onImported={refresh}
      />
    </div>
  )
}
