import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { openPath } from "@tauri-apps/plugin-opener"
import { ExternalLink, FileText, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import type { CustomerDocument } from "@/lib/types"
import { PagePlaceholder } from "@/components/page-placeholder"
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
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export function CustomerDocumentsPanel({ customerId }: { customerId: number }) {
  const [documents, setDocuments] = useState<CustomerDocument[] | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [docType, setDocType] = useState("")
  const [sourcePath, setSourcePath] = useState<string | null>(null)
  const [notes, setNotes] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [deleting, setDeleting] = useState<CustomerDocument | undefined>(
    undefined
  )

  async function refresh() {
    try {
      const rows = await invoke<CustomerDocument[]>(
        "list_customer_documents",
        { customerId }
      )
      setDocuments(rows)
    } catch (err) {
      toast.error(`Could not load documents: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  function openAddDialog() {
    setDocType("")
    setSourcePath(null)
    setNotes("")
    setDialogOpen(true)
  }

  async function pickFile() {
    try {
      const selected = await open({
        multiple: false,
        filters: [
          {
            name: "Documents",
            extensions: ["pdf", "png", "jpg", "jpeg", "gif", "webp"],
          },
        ],
      })
      if (typeof selected === "string") {
        setSourcePath(selected)
      }
    } catch (err) {
      toast.error(`Could not open file picker: ${err}`)
    }
  }

  async function handleAdd() {
    if (!docType.trim() || !sourcePath) {
      toast.error("Choose a document type and a file")
      return
    }
    setSubmitting(true)
    try {
      await invoke("add_customer_document", {
        customerId,
        docType: docType.trim(),
        sourcePath,
        notes: notes.trim().length > 0 ? notes.trim() : null,
      })
      toast.success("Document added")
      setDialogOpen(false)
      await refresh()
    } catch (err) {
      toast.error(`Could not add document: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleOpen(doc: CustomerDocument) {
    try {
      await openPath(doc.file_path)
    } catch (err) {
      toast.error(`Could not open document: ${err}`)
    }
  }

  async function confirmDelete() {
    if (!deleting) return
    try {
      await invoke("delete_customer_document", { id: deleting.id })
      toast.success("Document removed")
      setDeleting(undefined)
      await refresh()
    } catch (err) {
      toast.error(`Could not remove document: ${err}`)
    }
  }

  if (documents === null) {
    return <p className="text-sm text-muted-foreground">Loading...</p>
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-end">
        <Button size="sm" onClick={openAddDialog}>
          <Plus className="size-4" />
          Add document
        </Button>
      </div>

      {documents.length === 0 ? (
        <PagePlaceholder
          icon={FileText}
          title="No documents yet"
          description="Attach ID proofs or other documents for this customer."
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {documents.map((doc) => (
            <Card key={doc.id}>
              <CardContent className="flex items-start justify-between gap-2 py-4">
                <div>
                  <p className="font-medium">{doc.doc_type}</p>
                  <p className="text-xs text-muted-foreground">
                    {doc.created_at.slice(0, 10)}
                  </p>
                  {doc.notes && <p className="text-sm">{doc.notes}</p>}
                </div>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleOpen(doc)}
                  >
                    <ExternalLink className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleting(doc)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add document</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label>Document type</Label>
              <Input
                placeholder="e.g. Aadhaar, PAN, Photo ID"
                value={docType}
                onChange={(e) => setDocType(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label>File</Label>
              <Button type="button" variant="outline" onClick={pickFile}>
                {sourcePath ? "Change file" : "Choose file"}
              </Button>
              {sourcePath && (
                <p className="truncate text-xs text-muted-foreground">
                  {sourcePath}
                </p>
              )}
            </div>
            <div className="grid gap-2">
              <Label>Notes</Label>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" disabled={submitting} onClick={handleAdd}>
              Add document
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(undefined)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {deleting?.doc_type}?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the stored copy of this document from disk.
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
