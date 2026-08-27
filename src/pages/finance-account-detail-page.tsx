import { useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import { ArrowLeft, Landmark } from "lucide-react"
import { toast } from "sonner"

import type { FinanceAccountListItem, LedgerEntry } from "@/lib/types"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_CLASS, toneForSignedAmount } from "@/lib/value-tone"
import { PagePlaceholder } from "@/components/page-placeholder"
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

const statusVariant: Record<string, "default" | "secondary" | "destructive"> = {
  active: "default",
  completed: "secondary",
  overdue: "destructive",
  closed: "secondary",
}

export function FinanceAccountDetailPage() {
  const { id } = useParams<{ id: string }>()
  const financeAccountId = Number(id)
  const navigate = useNavigate()

  const [account, setAccount] = useState<FinanceAccountListItem | null>(null)
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null)

  async function refresh() {
    try {
      const [accountData, ledgerRows] = await Promise.all([
        invoke<FinanceAccountListItem>("get_finance_account_summary", {
          id: financeAccountId,
        }),
        invoke<LedgerEntry[]>("list_ledger", {
          financeAccountId,
          customerId: null,
        }),
      ])
      setAccount(accountData)
      // Ledger comes back newest-first; show it oldest-first so the balance
      // reads top-to-bottom the way a paper ledger does.
      setLedger([...ledgerRows].reverse())
    } catch (err) {
      toast.error(`Could not load finance account: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [financeAccountId])

  if (!account) {
    return (
      <p className="text-sm text-muted-foreground">Loading finance account...</p>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <Button
        variant="ghost"
        size="sm"
        className="w-fit"
        onClick={() => navigate("/finance")}
      >
        <ArrowLeft className="size-4" />
        Back to finance
      </Button>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold">{account.finance_code}</h2>
            <Badge variant={statusVariant[account.status] ?? "default"}>
              {account.status}
            </Badge>
          </div>
          <button
            type="button"
            className="text-sm text-muted-foreground hover:underline"
            onClick={() => navigate(`/customers/${account.customer_id}`)}
          >
            {account.customer_name}
          </button>
          <p className="text-xs text-muted-foreground">
            {account.collection_frequency} · since {account.start_date}
          </p>
        </div>

        <div className="grid grid-cols-4 gap-6 text-right">
          <div>
            <p className="text-xs text-muted-foreground">Payments</p>
            <p className="text-sm font-medium">{account.payment_count}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">IT</p>
            <p className="text-sm font-medium text-yellow-600">
              {formatPaise(account.interest_amount)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Collected</p>
            <p className={`text-sm font-medium ${VALUE_TONE_CLASS.good}`}>
              {formatPaise(account.amount_collected)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Outstanding</p>
            <p className={`text-sm font-medium ${VALUE_TONE_CLASS.critical}`}>
              {formatPaise(account.outstanding_balance)}
            </p>
          </div>
        </div>
      </div>

      {ledger === null ? (
        <p className="text-sm text-muted-foreground">Loading history...</p>
      ) : ledger.length === 0 ? (
        <PagePlaceholder
          icon={Landmark}
          title="No collections recorded yet"
          description="Payments recorded against this account will appear here, one row per collection."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead>Balance</TableHead>
              <TableHead>Amount paid</TableHead>
              <TableHead>New balance</TableHead>
              <TableHead>Mode</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ledger.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell>{entry.payment_date}</TableCell>
                <TableCell>
                  <div className="font-medium">{entry.payment_code}</div>
                  {entry.payment_type === "reversal" && (
                    <div className="text-xs text-muted-foreground">reversal</div>
                  )}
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
                <TableCell className="capitalize">
                  {entry.payment_mode.replace("_", " ")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
