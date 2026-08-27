import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import { openUrl } from "@tauri-apps/plugin-opener"
import { toBlob } from "html-to-image"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  FileText,
  MessageCircle,
  Printer,
  Search,
} from "lucide-react"
import { toast } from "sonner"

import type { CompanySettings, ReceiptDetail } from "@/lib/types"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_CLASS, toneForSignedAmount } from "@/lib/value-tone"
import { buildWhatsAppLink } from "@/lib/whatsapp"
import { PagePlaceholder } from "@/components/page-placeholder"
import { ReceiptView } from "@/components/receipt-view"
import { SearchInput } from "@/components/search-input"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

type SortDirection = "asc" | "desc"

export function ReceiptsPage() {
  const navigate = useNavigate()
  const [receipts, setReceipts] = useState<ReceiptDetail[] | null>(null)
  const [company, setCompany] = useState<CompanySettings | null>(null)
  const [logoUrl, setLogoUrl] = useState<string | null>(null)
  const [viewing, setViewing] = useState<ReceiptDetail | undefined>(undefined)
  const [search, setSearch] = useState("")
  const [statusSort, setStatusSort] = useState<SortDirection | null>(null)
  const receiptNodeRef = useRef<HTMLDivElement>(null)

  async function refresh() {
    try {
      const [receiptRows, companySettings] = await Promise.all([
        invoke<ReceiptDetail[]>("list_receipts"),
        invoke<CompanySettings>("get_company_settings"),
      ])
      setReceipts(receiptRows)
      setCompany(companySettings)

      if (companySettings.company_logo_path) {
        try {
          const url = await invoke<string>("read_file_as_data_url", {
            path: companySettings.company_logo_path,
          })
          setLogoUrl(url)
        } catch {
          setLogoUrl(null)
        }
      } else {
        setLogoUrl(null)
      }
    } catch (err) {
      toast.error(`Could not load receipts: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function handlePrint() {
    if (!viewing) return
    window.print()
    try {
      await invoke("mark_receipt_printed", { id: viewing.id })
      await refresh()
    } catch {
      // printed_at bookkeeping is best-effort; printing itself already happened
    }
  }

  async function handleWhatsApp() {
    if (!viewing) return
    if (!viewing.customer_phone) {
      toast.error("No phone number on file for this customer")
      return
    }
    const message = `Payment receipt ${viewing.receipt_code}\n${viewing.customer_name} — ${viewing.finance_code}\nPrevious balance: ${formatPaise(viewing.previous_balance)}\nReceived: ${formatPaise(viewing.amount_received)}\nRemaining balance: ${formatPaise(viewing.remaining_balance)}\nMode: ${viewing.payment_mode}`

    // wa.me links can only pre-fill text, not attach media, so the closest
    // thing to "send the image too" is putting it on the clipboard for the
    // user to paste (Ctrl+V) into the chat that opens below. Captures the
    // ReceiptView node itself, not its off-screen wrapper — the wrapper's
    // own `position: fixed` (needed to keep it off-canvas without
    // `display: none`, which would make it unrenderable) carries into
    // html-to-image's clone when it's the node passed in, which came out as
    // a blank white image instead of the receipt.
    if (receiptNodeRef.current) {
      try {
        const blob = await toBlob(receiptNodeRef.current, { pixelRatio: 2 })
        if (blob) {
          await navigator.clipboard.write([
            new ClipboardItem({ "image/png": blob }),
          ])
          toast.success(
            "Receipt image copied — paste it (Ctrl+V) into the WhatsApp chat"
          )
        }
      } catch (err) {
        toast.error(`Could not copy receipt image: ${err}`)
      }
    }

    try {
      await openUrl(buildWhatsAppLink(viewing.customer_phone, message))
    } catch (err) {
      toast.error(`Could not open WhatsApp: ${err}`)
    }
  }

  const visibleReceipts = useMemo(() => {
    const query = search.trim().toLowerCase()
    const filtered = (receipts ?? []).filter(
      (receipt) =>
        query.length === 0 ||
        receipt.receipt_code.toLowerCase().includes(query) ||
        receipt.customer_name.toLowerCase().includes(query) ||
        receipt.finance_code.toLowerCase().includes(query)
    )

    if (!statusSort) return filtered

    const sorted = [...filtered].sort((a, b) => {
      const statusA = a.printed_at ? "printed" : "not printed"
      const statusB = b.printed_at ? "printed" : "not printed"
      return statusA.localeCompare(statusB)
    })
    return statusSort === "asc" ? sorted : sorted.reverse()
  }, [receipts, search, statusSort])

  function toggleStatusSort() {
    setStatusSort((current) =>
      current === null ? "asc" : current === "asc" ? "desc" : null
    )
  }

  const StatusSortIcon =
    statusSort === "asc" ? ArrowUp : statusSort === "desc" ? ArrowDown : ArrowUpDown

  if (receipts === null || company === null) {
    return <p className="text-sm text-muted-foreground">Loading receipts...</p>
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <SearchInput
        placeholder="Search by receipt number, customer name, or finance ID"
        value={search}
        onChange={setSearch}
      />

      {receipts.length === 0 ? (
        <PagePlaceholder
          icon={FileText}
          title="No receipts generated yet"
          description="A receipt is generated automatically after every collection."
        />
      ) : visibleReceipts.length === 0 ? (
        <PagePlaceholder
          icon={Search}
          title="No receipts match your search"
          description="Try a different receipt number, customer name, or finance ID."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Receipt</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Finance</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Date</TableHead>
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
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleReceipts.map((receipt) => (
              <TableRow key={receipt.id}>
                <TableCell className="font-medium">
                  {receipt.receipt_code}
                </TableCell>
                <TableCell>
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() =>
                      navigate(`/customers/${receipt.customer_id}`)
                    }
                  >
                    {receipt.customer_name}
                  </button>
                </TableCell>
                <TableCell>
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() =>
                      navigate(`/finance/${receipt.finance_account_id}`)
                    }
                  >
                    {receipt.finance_code}
                  </button>
                </TableCell>
                <TableCell
                  className={
                    VALUE_TONE_CLASS[
                      toneForSignedAmount(receipt.amount_received, "info")
                    ]
                  }
                >
                  {formatPaise(receipt.amount_received)}
                </TableCell>
                <TableCell>{receipt.payment_date}</TableCell>
                <TableCell>
                  <Badge variant={receipt.printed_at ? "secondary" : "default"}>
                    {receipt.printed_at ? "Printed" : "Not printed"}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setViewing(receipt)}
                  >
                    View
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog
        open={!!viewing}
        onOpenChange={(open) => !open && setViewing(undefined)}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Receipt</DialogTitle>
          </DialogHeader>
          {viewing && (
            <ReceiptView
              receipt={viewing}
              company={company}
              logoUrl={logoUrl}
            />
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={!viewing?.customer_phone}
              title={
                viewing?.customer_phone ? undefined : "No phone number on file"
              }
              onClick={handleWhatsApp}
            >
              <MessageCircle className="size-4" />
              WhatsApp
            </Button>
            <Button onClick={handlePrint}>
              <Printer className="size-4" />
              Print / Save PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Kept outside the dialog: DialogContent centers itself with a
          `transform`, which traps `.print-area`'s absolute positioning
          inside the dialog's own box instead of the page — printing or
          capturing this off-screen copy instead avoids that entirely. */}
      <div className="receipt-offscreen-render-target">
        {viewing && (
          <ReceiptView
            ref={receiptNodeRef}
            receipt={viewing}
            company={company}
            logoUrl={logoUrl}
            className="print-area receipt-print-area"
          />
        )}
      </div>
    </div>
  )
}
