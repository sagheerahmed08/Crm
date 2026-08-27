import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Download,
  FileSpreadsheet,
  Receipt,
  Search,
} from "lucide-react"
import { toast } from "sonner"

import type { LedgerEntry, PaymentUpdateInput } from "@/lib/types"
import { todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { exportPayments } from "@/lib/entity-exports"
import { VALUE_TONE_CLASS, toneForSignedAmount } from "@/lib/value-tone"
import { PagePlaceholder } from "@/components/page-placeholder"
import { ImportWizardDialog } from "@/components/import-wizard-dialog"
import {
  PaymentEditDialog,
  type PaymentEditFormValues,
} from "@/components/payment-edit-dialog"
import { SearchInput } from "@/components/search-input"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

const typeLabel: Record<string, string> = {
  full: "Full",
  partial: "Partial",
  extra: "Extra",
  advance: "Advance",
  reversal: "Reversal",
}

const modeLabel: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank transfer",
}

type SortDirection = "asc" | "desc"

export function PaymentsPage() {
  const navigate = useNavigate()
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null)
  const [reversing, setReversing] = useState<LedgerEntry | undefined>(
    undefined
  )
  const [reversalNotes, setReversalNotes] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [editing, setEditing] = useState<LedgerEntry | undefined>(undefined)
  const [editSubmitting, setEditSubmitting] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [modeSort, setModeSort] = useState<SortDirection | null>(null)

  async function refresh() {
    try {
      const rows = await invoke<LedgerEntry[]>("list_ledger", {
        financeAccountId: null,
        customerId: null,
      })
      setLedger(rows)
    } catch (err) {
      toast.error(`Could not load payments: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  const alreadyReversedIds = new Set(
    (ledger ?? [])
      .map((e) => e.reverses_payment_id)
      .filter((id): id is number => id !== null)
  )

  const visibleLedger = useMemo(() => {
    const query = search.trim().toLowerCase()
    const filtered = (ledger ?? []).filter(
      (entry) =>
        query.length === 0 ||
        entry.payment_code.toLowerCase().includes(query) ||
        entry.customer_name.toLowerCase().includes(query)
    )

    if (!modeSort) return filtered

    const sorted = [...filtered].sort((a, b) =>
      a.payment_mode.localeCompare(b.payment_mode)
    )
    return modeSort === "asc" ? sorted : sorted.reverse()
  }, [ledger, search, modeSort])

  function toggleModeSort() {
    setModeSort((current) =>
      current === null ? "asc" : current === "asc" ? "desc" : null
    )
  }

  const ModeSortIcon =
    modeSort === "asc" ? ArrowUp : modeSort === "desc" ? ArrowDown : ArrowUpDown

  async function confirmReverse() {
    if (!reversing) return
    setSubmitting(true)
    try {
      await invoke("reverse_payment", {
        paymentId: reversing.id,
        reversalDate: todayIso(),
        notes: reversalNotes.trim().length > 0 ? reversalNotes.trim() : null,
      })
      toast.success("Payment reversed")
      setReversing(undefined)
      setReversalNotes("")
      await refresh()
    } catch (err) {
      toast.error(`Could not reverse payment: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleEditSubmit(values: PaymentEditFormValues) {
    if (!editing) return
    setEditSubmitting(true)
    try {
      const input: PaymentUpdateInput = {
        id: editing.id,
        amount: Math.round(values.amount * 100),
        payment_type: values.payment_type,
        payment_mode: values.payment_mode,
        payment_date: values.payment_date,
        notes: values.notes,
      }
      await invoke("update_payment", { input })
      toast.success("Payment updated")
      setEditing(undefined)
      await refresh()
    } catch (err) {
      toast.error(`Could not update payment: ${err}`)
    } finally {
      setEditSubmitting(false)
    }
  }

  if (ledger === null) {
    return <p className="text-sm text-muted-foreground">Loading payments...</p>
  }

  function handleExportXlsx() {
    exportPayments(visibleLedger)
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex items-center justify-between gap-2">
        <SearchInput
          placeholder="Search by payment number or customer name"
          value={search}
          onChange={setSearch}
        />
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={handleExportXlsx}
            disabled={visibleLedger.length === 0}
          >
            <Download className="size-4" />
            Export Excel
          </Button>
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            <FileSpreadsheet className="size-4" />
            Import from Excel
          </Button>
        </div>
      </div>

      {ledger.length === 0 ? (
        <PagePlaceholder
          icon={Receipt}
          title="No payments recorded yet"
          description="Record a payment from the Finance page — every collection appears here as an immutable ledger entry."
        />
      ) : visibleLedger.length === 0 ? (
        <PagePlaceholder
          icon={Search}
          title="No payments match your search"
          description="Try a different payment number or customer name."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Payment</TableHead>
              <TableHead>Customer / Finance</TableHead>
              <TableHead>Previous balance</TableHead>
              <TableHead>Received</TableHead>
              <TableHead>New balance</TableHead>
              <TableHead>
                <button
                  type="button"
                  className="flex items-center gap-1 hover:text-foreground"
                  onClick={toggleModeSort}
                >
                  Mode
                  <ModeSortIcon className="size-3.5" />
                </button>
              </TableHead>
              <TableHead>Type</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleLedger.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell>
                  <div className="font-medium">{entry.payment_code}</div>
                  <div className="text-xs text-muted-foreground">
                    {entry.payment_date} · {entry.collected_at.slice(11, 16)}
                  </div>
                </TableCell>
                <TableCell>
                  <button
                    type="button"
                    className="block hover:underline"
                    onClick={() => navigate(`/customers/${entry.customer_id}`)}
                  >
                    {entry.customer_name}
                  </button>
                  <button
                    type="button"
                    className="block text-xs text-muted-foreground hover:underline"
                    onClick={() =>
                      navigate(`/finance/${entry.finance_account_id}`)
                    }
                  >
                    {entry.finance_code}
                  </button>
                </TableCell>
                <TableCell className={VALUE_TONE_CLASS.warning}>
                  {formatPaise(entry.previous_balance)}
                </TableCell>
                <TableCell
                  className={VALUE_TONE_CLASS[toneForSignedAmount(entry.amount)]}
                >
                  {formatPaise(entry.amount)}
                </TableCell>
                <TableCell
                  className={
                    entry.new_balance > 0 ? VALUE_TONE_CLASS.critical : undefined
                  }
                >
                  {formatPaise(entry.new_balance)}
                </TableCell>
                <TableCell>{modeLabel[entry.payment_mode]}</TableCell>
                <TableCell>
                  <Badge
                    variant={
                      entry.payment_type === "reversal"
                        ? "destructive"
                        : "secondary"
                    }
                  >
                    {typeLabel[entry.payment_type]}
                  </Badge>
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={entry.payment_type === "reversal"}
                    onClick={() => setEditing(entry)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={
                      entry.payment_type === "reversal" ||
                      alreadyReversedIds.has(entry.id)
                    }
                    onClick={() => setReversing(entry)}
                  >
                    Reverse
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <AlertDialog
        open={!!reversing}
        onOpenChange={(open) => {
          if (!open) {
            setReversing(undefined)
            setReversalNotes("")
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Reverse {reversing?.payment_code}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This creates a new reversal entry for{" "}
              {reversing ? formatPaise(reversing.amount) : ""} — the original
              payment is kept for the audit trail rather than deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea
            placeholder="Reason for reversal (optional)"
            value={reversalNotes}
            onChange={(e) => setReversalNotes(e.target.value)}
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={submitting} onClick={confirmReverse}>
              Reverse payment
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PaymentEditDialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined)
        }}
        entry={editing}
        onSubmit={handleEditSubmit}
        submitting={editSubmitting}
      />

      <ImportWizardDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        target="payment"
        onImported={refresh}
      />
    </div>
  )
}
