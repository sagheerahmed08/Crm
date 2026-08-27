import { useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Check, Download, Loader2 } from "lucide-react"
import { toast } from "sonner"

import type {
  CustomerListItem,
  FinanceAccountListItem,
  LedgerEntry,
} from "@/lib/types"
import {
  exportCustomers,
  exportFinanceAccounts,
  exportPayments,
} from "@/lib/entity-exports"
import { notifyProfileSwitched } from "@/lib/profile-events"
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
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

type BackupKey = "customers" | "finance" | "payments"

const BACKUPS: { key: BackupKey; label: string }[] = [
  { key: "customers", label: "Customers" },
  { key: "finance", label: "Finance accounts" },
  { key: "payments", label: "Payments" },
]

/**
 * Deleting a user destroys a whole dataset, so the flow deliberately makes
 * that hard to do by accident: a warning naming what goes, one-click Excel
 * backups of the three things worth keeping, and then typing the user's own
 * name to confirm. The backups are offered rather than forced — the user may
 * genuinely want a throwaway gone — but the delete button stays visibly
 * secondary to them until it's typed.
 */
export function DeleteUserDialog({
  open,
  onOpenChange,
  userName,
  canDelete,
  onDeleted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  userName: string
  canDelete: boolean
  onDeleted: () => void
}) {
  const [confirmText, setConfirmText] = useState("")
  const [exported, setExported] = useState<Record<string, boolean>>({})
  const [exporting, setExporting] = useState<BackupKey | null>(null)
  const [deleting, setDeleting] = useState(false)

  function handleOpenChange(next: boolean) {
    onOpenChange(next)
    if (!next) {
      setConfirmText("")
      setExported({})
      setExporting(null)
    }
  }

  async function handleExport(key: BackupKey) {
    setExporting(key)
    try {
      if (key === "customers") {
        await exportCustomers(await invoke<CustomerListItem[]>("list_customers"))
      } else if (key === "finance") {
        await exportFinanceAccounts(
          await invoke<FinanceAccountListItem[]>("list_finance_accounts", {
            customerId: null,
          })
        )
      } else {
        await exportPayments(
          await invoke<LedgerEntry[]>("list_ledger", {
            financeAccountId: null,
            customerId: null,
          })
        )
      }
      setExported((current) => ({ ...current, [key]: true }))
    } catch (err) {
      toast.error(`Could not export: ${err}`)
    } finally {
      setExporting(null)
    }
  }

  async function handleDelete() {
    setDeleting(true)
    try {
      const nowActive = await invoke<string>("delete_current_profile")
      handleOpenChange(false)
      // The backend has already moved to the surviving user, so the UI just
      // needs to reload over that user's data — same path as a switch.
      notifyProfileSwitched()
      onDeleted()
      toast.success(`User deleted — now using ${nowActive}`)
    } catch (err) {
      toast.error(`Could not delete user: ${err}`)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete "{userName}"?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                This permanently deletes everything belonging to this user —
                every customer, finance account, payment, receipt, reminder,
                uploaded photo and document, and their company settings.{" "}
                <strong className="text-destructive">
                  It cannot be undone.
                </strong>
              </p>
              <p>
                Other users are not affected, and backup files already saved
                elsewhere are left alone.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        {canDelete ? (
          <>
            <div className="rounded-md border p-3">
              <p className="text-sm font-medium">Save a copy first</p>
              <p className="mb-3 text-xs text-muted-foreground">
                Export this user's records to Excel while you still can.
              </p>
              <div className="flex flex-wrap gap-2">
                {BACKUPS.map(({ key, label }) => (
                  <Button
                    key={key}
                    size="sm"
                    variant={exported[key] ? "secondary" : "outline"}
                    disabled={exporting !== null || deleting}
                    onClick={() => handleExport(key)}
                  >
                    {exporting === key ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : exported[key] ? (
                      <Check className="size-4" />
                    ) : (
                      <Download className="size-4" />
                    )}
                    {label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="grid gap-1.5">
              <label
                htmlFor="delete-user-confirm"
                className="text-sm text-muted-foreground"
              >
                Type <strong className="text-foreground">{userName}</strong> to
                confirm
              </label>
              <Input
                id="delete-user-confirm"
                autoFocus
                placeholder={userName}
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
              />
            </div>
          </>
        ) : (
          <p className="rounded-md border border-destructive/50 p-3 text-sm text-muted-foreground">
            This is the only user, so it can't be deleted — the app always has
            one. Add another user from the switcher at the bottom of the
            sidebar first, or use <strong>Reset all data</strong> above to
            empty this one without removing it.
          </p>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
          {canDelete && (
            <AlertDialogAction
              variant="destructive"
              disabled={confirmText.trim() !== userName.trim() || deleting}
              onClick={(e) => {
                e.preventDefault()
                handleDelete()
              }}
            >
              {deleting ? "Deleting..." : "Delete this user"}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
