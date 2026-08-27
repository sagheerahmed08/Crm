import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import { ArrowLeft, RotateCcw, Search, UserX } from "lucide-react"
import { toast } from "sonner"

import type { CustomerListItem } from "@/lib/types"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_CLASS } from "@/lib/value-tone"
import { PagePlaceholder } from "@/components/page-placeholder"
import { SearchInput } from "@/components/search-input"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export function DeletedCustomersPage() {
  const navigate = useNavigate()
  const [customers, setCustomers] = useState<CustomerListItem[] | null>(null)
  const [search, setSearch] = useState("")
  const [restoringId, setRestoringId] = useState<number | null>(null)

  async function refresh() {
    try {
      const rows = await invoke<CustomerListItem[]>("list_deleted_customers")
      setCustomers(rows)
    } catch (err) {
      toast.error(`Could not load deleted customers: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function handleRestore(customer: CustomerListItem) {
    setRestoringId(customer.id)
    try {
      await invoke("restore_customer", { id: customer.id })
      toast.success(`${customer.name} restored to the customer list`)
      await refresh()
    } catch (err) {
      toast.error(`Could not restore customer: ${err}`)
    } finally {
      setRestoringId(null)
    }
  }

  const visibleCustomers = useMemo(() => {
    const query = search.trim().toLowerCase()
    return (customers ?? []).filter(
      (customer) =>
        query.length === 0 ||
        customer.name.toLowerCase().includes(query) ||
        customer.customer_code.toLowerCase().includes(query) ||
        (customer.phone ?? "").toLowerCase().includes(query)
    )
  }, [customers, search])

  if (customers === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Loading deleted customers...
      </p>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <Button
        variant="ghost"
        size="sm"
        className="w-fit"
        onClick={() => navigate("/customers")}
      >
        <ArrowLeft className="size-4" />
        Back to customers
      </Button>

      <SearchInput
        placeholder="Search by name, customer code, or phone"
        value={search}
        onChange={setSearch}
      />

      {customers.length === 0 ? (
        <PagePlaceholder
          icon={UserX}
          title="No deleted customers"
          description="Customers removed while they still had a finance account, payment, document, reference, or reminder on file show up here instead of being lost — restore one to bring it back to the customer list."
        />
      ) : visibleCustomers.length === 0 ? (
        <PagePlaceholder
          icon={Search}
          title="No deleted customers match your search"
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
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleCustomers.map((customer) => (
              <TableRow key={customer.id}>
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
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={restoringId === customer.id}
                    onClick={() => handleRestore(customer)}
                  >
                    <RotateCcw className="size-4" />
                    Restore
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
