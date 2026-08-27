import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Plus, Trash2, Users } from "lucide-react"
import { toast } from "sonner"

import type { CustomerReference, CustomerReferenceInput } from "@/lib/types"
import { PagePlaceholder } from "@/components/page-placeholder"
import {
  ReferenceFormDialog,
  type ReferenceFormValues,
} from "@/components/reference-form-dialog"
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
import { Card, CardContent } from "@/components/ui/card"

export function CustomerReferencesPanel({ customerId }: { customerId: number }) {
  const [references, setReferences] = useState<CustomerReference[] | null>(
    null
  )
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<CustomerReference | undefined>(
    undefined
  )
  const [deleting, setDeleting] = useState<CustomerReference | undefined>(
    undefined
  )
  const [submitting, setSubmitting] = useState(false)

  async function refresh() {
    try {
      const rows = await invoke<CustomerReference[]>(
        "list_customer_references",
        { customerId }
      )
      setReferences(rows)
    } catch (err) {
      toast.error(`Could not load references: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  async function handleSubmit(values: ReferenceFormValues) {
    setSubmitting(true)
    try {
      const input: CustomerReferenceInput = { customer_id: customerId, ...values }
      if (editing) {
        await invoke("update_customer_reference", { id: editing.id, input })
        toast.success("Reference updated")
      } else {
        await invoke("add_customer_reference", { input })
        toast.success("Reference added")
      }
      setDialogOpen(false)
      await refresh()
    } catch (err) {
      toast.error(`Could not save reference: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function confirmDelete() {
    if (!deleting) return
    try {
      await invoke("delete_customer_reference", { id: deleting.id })
      toast.success("Reference removed")
      setDeleting(undefined)
      await refresh()
    } catch (err) {
      toast.error(`Could not remove reference: ${err}`)
    }
  }

  if (references === null) {
    return <p className="text-sm text-muted-foreground">Loading...</p>
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-end">
        <Button
          size="sm"
          onClick={() => {
            setEditing(undefined)
            setDialogOpen(true)
          }}
        >
          <Plus className="size-4" />
          Add reference
        </Button>
      </div>

      {references.length === 0 ? (
        <PagePlaceholder
          icon={Users}
          title="No guarantors or references yet"
          description="Add a guarantor or reference contact for this customer."
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {references.map((reference) => (
            <Card key={reference.id}>
              <CardContent className="flex items-start justify-between gap-2 py-4">
                <div>
                  <p className="font-medium">{reference.name}</p>
                  {reference.relation && (
                    <p className="text-xs text-muted-foreground">
                      {reference.relation}
                    </p>
                  )}
                  {reference.phone && (
                    <p className="text-sm">{reference.phone}</p>
                  )}
                  {reference.address && (
                    <p className="text-xs text-muted-foreground">
                      {reference.address}
                    </p>
                  )}
                </div>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditing(reference)
                      setDialogOpen(true)
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleting(reference)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <ReferenceFormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        reference={editing}
        onSubmit={handleSubmit}
        submitting={submitting}
      />

      <AlertDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(undefined)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the reference contact. It does not affect the
              customer's finance or payment history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
