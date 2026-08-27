import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Download,
  FileSpreadsheet,
  Plus,
  Search,
  UserX,
  Users,
} from "lucide-react"
import { toast } from "sonner"

import type { Customer, CustomerListItem } from "@/lib/types"
import { formatPaise } from "@/lib/currency"
import { exportCustomers } from "@/lib/entity-exports"
import { VALUE_TONE_CLASS } from "@/lib/value-tone"
import { PagePlaceholder } from "@/components/page-placeholder"
import {
  CustomerFormDialog,
  type CustomerFormValues,
} from "@/components/customer-form-dialog"
import { ImportWizardDialog } from "@/components/import-wizard-dialog"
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

type SortDirection = "asc" | "desc"

export function CustomersPage() {
  const navigate = useNavigate()
  const [customers, setCustomers] = useState<CustomerListItem[] | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Customer | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [statusSort, setStatusSort] = useState<SortDirection | null>(null)
  const [deleting, setDeleting] = useState<CustomerListItem | undefined>(
    undefined
  )
  const [deleteSubmitting, setDeleteSubmitting] = useState(false)

  async function refresh() {
    try {
      const rows = await invoke<CustomerListItem[]>("list_customers")
      setCustomers(rows)
    } catch (err) {
      toast.error(`Could not load customers: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function openCreate() {
    setEditing(undefined)
    setDialogOpen(true)
  }

  async function openEdit(id: number) {
    try {
      const customer = await invoke<Customer>("get_customer", { id })
      setEditing(customer)
      setDialogOpen(true)
    } catch (err) {
      toast.error(`Could not load customer: ${err}`)
    }
  }

  async function handleSubmit(values: CustomerFormValues) {
    setSubmitting(true)
    try {
      if (editing) {
        await invoke("update_customer", { id: editing.id, input: values })
        toast.success("Customer updated")
      } else {
        await invoke("create_customer", { input: values })
        toast.success("Customer added")
      }
      setDialogOpen(false)
      await refresh()
    } catch (err) {
      toast.error(`Could not save customer: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleConfirmDelete() {
    if (!deleting) return
    setDeleteSubmitting(true)
    try {
      await invoke("delete_customer", { id: deleting.id })
      toast.success("Customer removed")
      setDeleting(undefined)
      await refresh()
    } catch (err) {
      toast.error(`Could not remove customer: ${err}`)
    } finally {
      setDeleteSubmitting(false)
    }
  }

  const visibleCustomers = useMemo(() => {
    const query = search.trim().toLowerCase()
    const filtered = (customers ?? []).filter(
      (customer) =>
        query.length === 0 ||
        customer.name.toLowerCase().includes(query) ||
        customer.customer_code.toLowerCase().includes(query) ||
        (customer.phone ?? "").toLowerCase().includes(query)
    )

    if (!statusSort) return filtered

    const sorted = [...filtered].sort((a, b) => {
      const statusA = a.is_active ? "active" : "inactive"
      const statusB = b.is_active ? "active" : "inactive"
      return statusA.localeCompare(statusB)
    })
    return statusSort === "asc" ? sorted : sorted.reverse()
  }, [customers, search, statusSort])

  function toggleStatusSort() {
    setStatusSort((current) =>
      current === null ? "asc" : current === "asc" ? "desc" : null
    )
  }

  const StatusSortIcon =
    statusSort === "asc" ? ArrowUp : statusSort === "desc" ? ArrowDown : ArrowUpDown

  function handleExportXlsx() {
    exportCustomers(visibleCustomers)
  }

  if (customers === null) {
    return (
      <p className="text-sm text-muted-foreground">Loading customers...</p>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex items-center justify-between gap-2">
        <SearchInput
          placeholder="Search by name, customer code, or phone"
          value={search}
          onChange={setSearch}
        />
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => navigate("/customers/deleted")}>
            <UserX className="size-4" />
            Deleted customers
          </Button>
          <Button
            variant="outline"
            onClick={handleExportXlsx}
            disabled={visibleCustomers.length === 0}
          >
            <Download className="size-4" />
            Export Excel
          </Button>
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            <FileSpreadsheet className="size-4" />
            Import from Excel
          </Button>
          <Button onClick={openCreate}>
            <Plus className="size-4" />
            Add customer
          </Button>
        </div>
      </div>

      {customers.length === 0 ? (
        <PagePlaceholder
          icon={Users}
          title="No customers yet"
          description="Add your first customer to start tracking finance accounts and collections."
        />
      ) : visibleCustomers.length === 0 ? (
        <PagePlaceholder
          icon={Search}
          title="No customers match your search"
          description="Try a different name, customer code, or phone number."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>Active accounts</TableHead>
              <TableHead>Outstanding</TableHead>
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
            {visibleCustomers.map((customer) => (
              <TableRow
                key={customer.id}
                className="cursor-pointer"
                onClick={() => navigate(`/customers/${customer.id}`)}
              >
                <TableCell>
                  <div className="font-medium">{customer.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {customer.customer_code}
                  </div>
                </TableCell>
                <TableCell>{customer.phone ?? "—"}</TableCell>
                <TableCell>{customer.active_finance_count}</TableCell>
                <TableCell className={VALUE_TONE_CLASS.warning}>
                  {formatPaise(customer.total_outstanding)}
                </TableCell>
                <TableCell>
                  <Badge variant={customer.is_active ? "default" : "secondary"}>
                    {customer.is_active ? "Active" : "Inactive"}
                  </Badge>
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation()
                      openEdit(customer.id)
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation()
                      setDeleting(customer)
                    }}
                  >
                    Delete
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <CustomerFormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        customer={editing}
        onSubmit={handleSubmit}
        submitting={submitting}
      />

      <ImportWizardDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        target="customer"
        onImported={refresh}
      />

      <AlertDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              If nothing else references this customer, their record is
              deleted for good. Otherwise — finance accounts, payments,
              documents, references, or reminders on file — that data is
              kept (still reachable from Finance, Payments, and Receipts);
              the customer just won't be listed here anymore.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteSubmitting}
              onClick={handleConfirmDelete}
            >
              Delete customer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
