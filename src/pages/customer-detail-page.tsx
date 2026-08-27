import { useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { ArrowLeft, User } from "lucide-react"
import { toast } from "sonner"

import type {
  Customer,
  CustomerInput,
  FinanceAccountListItem,
  LedgerEntry,
} from "@/lib/types"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_CLASS, toneForSignedAmount } from "@/lib/value-tone"
import {
  CustomerFormDialog,
  type CustomerFormValues,
} from "@/components/customer-form-dialog"
import { CustomerDocumentsPanel } from "@/components/customer-documents-panel"
import { CustomerReferencesPanel } from "@/components/customer-references-panel"
import { PagePlaceholder } from "@/components/page-placeholder"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export function CustomerDetailPage() {
  const { id } = useParams<{ id: string }>()
  const customerId = Number(id)
  const navigate = useNavigate()

  const [customer, setCustomer] = useState<Customer | null>(null)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  const [financeAccounts, setFinanceAccounts] = useState<
    FinanceAccountListItem[] | null
  >(null)
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null)
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  async function refreshCustomer() {
    try {
      const data = await invoke<Customer>("get_customer", { id: customerId })
      setCustomer(data)
      if (data.photo_path) {
        try {
          const url = await invoke<string>("read_file_as_data_url", {
            path: data.photo_path,
          })
          setPhotoUrl(url)
        } catch {
          setPhotoUrl(null)
        }
      } else {
        setPhotoUrl(null)
      }
    } catch (err) {
      toast.error(`Could not load customer: ${err}`)
    }
  }

  async function refreshFinance() {
    try {
      const [accounts, payments] = await Promise.all([
        invoke<FinanceAccountListItem[]>("list_finance_accounts", {
          customerId,
        }),
        invoke<LedgerEntry[]>("list_ledger", {
          financeAccountId: null,
          customerId,
        }),
      ])
      setFinanceAccounts(accounts)
      setLedger(payments)
    } catch (err) {
      toast.error(`Could not load finance history: ${err}`)
    }
  }

  useEffect(() => {
    refreshCustomer()
    refreshFinance()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  async function handleEditSubmit(values: CustomerFormValues) {
    setSubmitting(true)
    try {
      const input: CustomerInput = values
      await invoke("update_customer", { id: customerId, input })
      toast.success("Customer updated")
      setEditDialogOpen(false)
      await refreshCustomer()
    } catch (err) {
      toast.error(`Could not update customer: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleUploadPhoto() {
    try {
      const selected = await open({
        multiple: false,
        filters: [
          { name: "Image", extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
        ],
      })
      if (typeof selected !== "string") return

      await invoke("save_customer_photo", {
        customerId,
        sourcePath: selected,
      })
      toast.success("Photo updated")
      await refreshCustomer()
    } catch (err) {
      toast.error(`Could not update photo: ${err}`)
    }
  }

  if (!customer) {
    return <p className="text-sm text-muted-foreground">Loading customer...</p>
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

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex flex-col items-center gap-2">
            <Avatar className="size-16">
              <AvatarImage src={photoUrl ?? undefined} alt={customer.name} />
              <AvatarFallback>
                <User className="size-6" />
              </AvatarFallback>
            </Avatar>
            <Button variant="link" size="sm" onClick={handleUploadPhoto}>
              {photoUrl ? "Change photo" : "Add photo"}
            </Button>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold">{customer.name}</h2>
              <Badge variant={customer.is_active ? "default" : "secondary"}>
                {customer.is_active ? "Active" : "Inactive"}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              {customer.customer_code}
              {customer.phone ? ` · ${customer.phone}` : ""}
            </p>
            {customer.occupation && (
              <p className="text-sm text-muted-foreground">
                {customer.occupation}
              </p>
            )}
          </div>
        </div>
        <Button onClick={() => setEditDialogOpen(true)}>Edit customer</Button>
      </div>

      <Tabs
        defaultValue="overview"
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="references">References</TabsTrigger>
          <TabsTrigger value="finance">Finance history</TabsTrigger>
          <TabsTrigger value="payments">Payment history</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <p className="text-xs text-muted-foreground">WhatsApp</p>
            <p className="text-sm">{customer.whatsapp_phone ?? "—"}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Alternate phone</p>
            <p className="text-sm">{customer.alternate_phone ?? "—"}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs text-muted-foreground">Address</p>
            <p className="text-sm">{customer.address ?? "—"}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs text-muted-foreground">Notes</p>
            <p className="text-sm">{customer.notes ?? "—"}</p>
          </div>
        </TabsContent>

        <TabsContent value="documents">
          <CustomerDocumentsPanel customerId={customerId} />
        </TabsContent>

        <TabsContent value="references">
          <CustomerReferencesPanel customerId={customerId} />
        </TabsContent>

        <TabsContent
          value="finance"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {financeAccounts === null ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : financeAccounts.length === 0 ? (
            <PagePlaceholder
              icon={User}
              title="No finance accounts yet"
              description="This customer doesn't have any finance accounts. Create one from the Finance page."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead>Frequency</TableHead>
                  <TableHead>Total payable</TableHead>
                  <TableHead>Collected</TableHead>
                  <TableHead>Outstanding</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {financeAccounts.map((account) => (
                  <TableRow key={account.id}>
                    <TableCell>
                      <div className="font-medium">{account.finance_code}</div>
                      <div className="text-xs text-muted-foreground">
                        since {account.start_date}
                      </div>
                    </TableCell>
                    <TableCell className="capitalize">
                      {account.collection_frequency}
                    </TableCell>
                    <TableCell className={VALUE_TONE_CLASS.info}>
                      {formatPaise(account.total_payable)}
                    </TableCell>
                    <TableCell className={VALUE_TONE_CLASS.good}>
                      {formatPaise(account.amount_collected)}
                    </TableCell>
                    <TableCell className={VALUE_TONE_CLASS.critical}>
                      {formatPaise(account.outstanding_balance)}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          account.status === "active" ? "default" : "secondary"
                        }
                      >
                        {account.status}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>

        <TabsContent
          value="payments"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {ledger === null ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : ledger.length === 0 ? (
            <PagePlaceholder
              icon={User}
              title="No payments yet"
              description="Payments collected against this customer's finance accounts will appear here."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Payment</TableHead>
                  <TableHead>Finance</TableHead>
                  <TableHead>Previous balance</TableHead>
                  <TableHead>Received</TableHead>
                  <TableHead>New balance</TableHead>
                  <TableHead>Mode</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ledger.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell>
                      <div className="font-medium">{entry.payment_code}</div>
                      <div className="text-xs text-muted-foreground">
                        {entry.payment_date}
                      </div>
                    </TableCell>
                    <TableCell>{entry.finance_code}</TableCell>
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
        </TabsContent>
      </Tabs>

      <CustomerFormDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        customer={customer}
        onSubmit={handleEditSubmit}
        submitting={submitting}
      />
    </div>
  )
}
