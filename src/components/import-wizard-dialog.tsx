import { useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { toast } from "sonner"

import type { CustomerListItem, FinanceAccountListItem } from "@/lib/types"
import {
  IMPORT_FIELD_SPECS,
  autoMapColumns,
  validateCustomerRow,
  validateFinanceRow,
  validatePaymentRow,
  type ImportTarget,
} from "@/lib/import-schemas"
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

type Step = "select" | "sheet" | "map" | "review" | "importing" | "done"

const TARGET_LABEL: Record<ImportTarget, string> = {
  customer: "customers",
  finance: "finance accounts",
  payment: "payments",
}

const TARGET_COMMAND: Record<ImportTarget, string> = {
  customer: "create_customer",
  finance: "create_finance_account",
  payment: "create_payment",
}

const NO_COLUMN = "__none__"

export function ImportWizardDialog({
  open: dialogOpen,
  onOpenChange,
  target,
  onImported,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: ImportTarget
  onImported: () => void
}) {
  const [step, setStep] = useState<Step>("select")
  const [filePath, setFilePath] = useState<string | null>(null)
  const [sheets, setSheets] = useState<string[]>([])
  const [selectedSheet, setSelectedSheet] = useState<string>("")
  const [rows, setRows] = useState<string[][]>([])
  const [mapping, setMapping] = useState<Record<string, number>>({})
  const [autoMappedCount, setAutoMappedCount] = useState(0)
  const [validated, setValidated] = useState<
    { rowIndex: number; ok: boolean; error?: string; value?: unknown }[]
  >([])
  const [progress, setProgress] = useState({ done: 0, total: 0, succeeded: 0 })
  const [failures, setFailures] = useState<string[]>([])

  const fieldSpecs = IMPORT_FIELD_SPECS[target]
  const headers = rows[0] ?? []
  const dataRows = rows.slice(1)

  function reset() {
    setStep("select")
    setFilePath(null)
    setSheets([])
    setSelectedSheet("")
    setRows([])
    setMapping({})
    setAutoMappedCount(0)
    setValidated([])
    setProgress({ done: 0, total: 0, succeeded: 0 })
    setFailures([])
  }

  async function handleSelectFile() {
    try {
      const selected = await open({
        multiple: false,
        filters: [
          { name: "Excel", extensions: ["xlsx", "xls", "xlsb", "ods"] },
        ],
      })
      if (typeof selected !== "string") return
      setFilePath(selected)

      const sheetNames = await invoke<string[]>("list_spreadsheet_sheets", {
        path: selected,
      })
      setSheets(sheetNames)

      if (sheetNames.length === 1) {
        await loadSheet(selected, sheetNames[0])
      } else {
        setSelectedSheet(sheetNames[0] ?? "")
        setStep("sheet")
      }
    } catch (err) {
      toast.error(`Could not read file: ${err}`)
    }
  }

  async function loadSheet(path: string, sheet: string) {
    try {
      const data = await invoke<string[][]>("read_spreadsheet_rows", {
        path,
        sheetName: sheet,
      })
      setRows(data)
      setSelectedSheet(sheet)
      // A file exported by this app arrives fully mapped, since its headers
      // are the field labels themselves.
      const autoMapped = autoMapColumns(target, data[0] ?? [])
      setMapping(autoMapped)
      // Counted here, not from `mapping` later, so the message keeps
      // reporting what was matched automatically rather than growing as
      // the user fixes columns by hand.
      setAutoMappedCount(Object.keys(autoMapped).length)
      setStep("map")
    } catch (err) {
      toast.error(`Could not read sheet: ${err}`)
    }
  }

  async function handleValidate() {
    const mappedRows = dataRows.map((row) => {
      const record: Record<string, string> = {}
      for (const field of fieldSpecs) {
        const colIndex = mapping[field.key]
        record[field.key] =
          colIndex !== undefined ? row[colIndex] ?? "" : ""
      }
      return record
    })

    try {
      if (target === "customer") {
        setValidated(
          mappedRows.map((record, i) => {
            const result = validateCustomerRow(record)
            return result.ok
              ? { rowIndex: i, ok: true, value: result.value }
              : { rowIndex: i, ok: false, error: result.error }
          })
        )
      } else if (target === "finance") {
        const customers = await invoke<CustomerListItem[]>("list_customers")
        setValidated(
          mappedRows.map((record, i) => {
            const result = validateFinanceRow(record, customers)
            return result.ok
              ? { rowIndex: i, ok: true, value: result.value }
              : { rowIndex: i, ok: false, error: result.error }
          })
        )
      } else {
        const accounts = await invoke<FinanceAccountListItem[]>(
          "list_finance_accounts",
          { customerId: null }
        )
        setValidated(
          mappedRows.map((record, i) => {
            const result = validatePaymentRow(record, accounts)
            return result.ok
              ? { rowIndex: i, ok: true, value: result.value }
              : { rowIndex: i, ok: false, error: result.error }
          })
        )
      }
      setStep("review")
    } catch (err) {
      toast.error(`Could not validate rows: ${err}`)
    }
  }

  async function handleImport() {
    const validRows = validated.filter((v) => v.ok)
    setStep("importing")
    setProgress({ done: 0, total: validRows.length, succeeded: 0 })
    const errs: string[] = []

    for (const row of validRows) {
      try {
        await invoke(TARGET_COMMAND[target], { input: row.value })
        setProgress((p) => ({ ...p, done: p.done + 1, succeeded: p.succeeded + 1 }))
      } catch (err) {
        errs.push(`Row ${row.rowIndex + 2}: ${err}`)
        setProgress((p) => ({ ...p, done: p.done + 1 }))
      }
    }

    setFailures(errs)
    setStep("done")
    onImported()
  }

  function handleClose(open: boolean) {
    if (!open) reset()
    onOpenChange(open)
  }

  const validCount = validated.filter((v) => v.ok).length
  const invalidCount = validated.length - validCount

  return (
    <Dialog open={dialogOpen} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import {TARGET_LABEL[target]} from Excel</DialogTitle>
        </DialogHeader>

        {step === "select" && (
          <div className="flex flex-col items-center gap-4 py-8">
            <p className="text-sm text-muted-foreground">
              Select an Excel file to begin.
            </p>
            <Button onClick={handleSelectFile}>Choose file</Button>
          </div>
        )}

        {step === "sheet" && (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              This file has multiple sheets — pick the one to import from.
            </p>
            <Select value={selectedSheet} onValueChange={setSelectedSheet}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sheets.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <DialogFooter>
              <Button
                onClick={() => filePath && loadSheet(filePath, selectedSheet)}
              >
                Next
              </Button>
            </DialogFooter>
          </div>
        )}

        {step === "map" && (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              {autoMappedCount > 0
                ? `Matched ${autoMappedCount} of ${fieldSpecs.length} fields to columns by name — check them and change any that are wrong. ${dataRows.length} row(s) found.`
                : `Map each field to a column from your spreadsheet. ${dataRows.length} row(s) found.`}
            </p>
            <div className="grid grid-cols-2 gap-3">
              {fieldSpecs.map((field) => (
                <div key={field.key} className="grid gap-1">
                  <label className="text-xs text-muted-foreground">
                    {field.label}
                    {field.required && " *"}
                    {field.hint && (
                      <span className="text-muted-foreground/70">
                        {" "}
                        — {field.hint}
                      </span>
                    )}
                  </label>
                  <Select
                    value={
                      mapping[field.key] !== undefined
                        ? String(mapping[field.key])
                        : NO_COLUMN
                    }
                    onValueChange={(v) =>
                      setMapping((m) => ({
                        ...m,
                        [field.key]: v === NO_COLUMN ? -1 : Number(v),
                      }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_COLUMN}>— Don't import —</SelectItem>
                      {headers.map((h, i) => (
                        <SelectItem key={i} value={String(i)}>
                          {h || `Column ${i + 1}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep("select")}>
                Back
              </Button>
              <Button
                onClick={handleValidate}
                disabled={fieldSpecs.some(
                  (f) =>
                    f.required &&
                    (mapping[f.key] === undefined || mapping[f.key] === -1)
                )}
              >
                Preview & validate
              </Button>
            </DialogFooter>
          </div>
        )}

        {step === "review" && (
          <div className="flex flex-col gap-4">
            <div className="flex gap-2">
              <Badge variant="default">{validCount} valid</Badge>
              {invalidCount > 0 && (
                <Badge variant="destructive">{invalidCount} will be skipped</Badge>
              )}
            </div>
            <div className="max-h-80 overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {validated.map((v) => (
                    <TableRow key={v.rowIndex}>
                      <TableCell>{v.rowIndex + 2}</TableCell>
                      <TableCell>
                        {v.ok ? (
                          <span className="text-emerald-600">Valid</span>
                        ) : (
                          <span className="text-destructive">{v.error}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep("map")}>
                Back
              </Button>
              <Button onClick={handleImport} disabled={validCount === 0}>
                Import {validCount} row(s)
              </Button>
            </DialogFooter>
          </div>
        )}

        {step === "importing" && (
          <div className="flex flex-col items-center gap-3 py-8">
            <p className="text-sm text-muted-foreground">
              Importing {progress.done} / {progress.total}...
            </p>
          </div>
        )}

        {step === "done" && (
          <div className="flex flex-col gap-4">
            <p className="text-sm">
              Imported {progress.succeeded} of {progress.total} rows
              successfully.
            </p>
            {failures.length > 0 && (
              <div className="max-h-60 overflow-auto rounded-md border p-2 text-xs text-destructive">
                {failures.map((f, i) => (
                  <p key={i}>{f}</p>
                ))}
              </div>
            )}
            <DialogFooter>
              <Button onClick={() => handleClose(false)}>Close</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
