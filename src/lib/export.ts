import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { toast } from "sonner"

/** How a column's values should be typed in the workbook. Amounts written
 * as numbers can be summed in Excel; dates written as dates sort correctly
 * and come back as dates on re-import, rather than as whatever Excel makes
 * of a string. */
export type ColumnKind = "text" | "number" | "date"

export type ExportColumn = {
  key: string
  label: string
  kind?: ColumnKind
}

/**
 * Saves rows to a real `.xlsx` workbook, asking where to put it first.
 *
 * The file is written by Rust (`export.rs`) rather than a JS library — the
 * `xlsx` npm package has unpatched high-severity advisories, so no
 * spreadsheet handling happens in JS at all, on the way in or out.
 */
export async function exportRowsToXlsx(
  filename: string,
  columns: ExportColumn[],
  rows: Record<string, unknown>[],
  sheetName?: string
) {
  const suggested = filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`

  let path: string | null
  try {
    path = await save({
      defaultPath: suggested,
      filters: [{ name: "Excel workbook", extensions: ["xlsx"] }],
    })
  } catch (err) {
    toast.error(`Could not open the save dialog: ${err}`)
    return
  }
  if (!path) return // the user cancelled

  // Cells go over as strings and are typed on the Rust side per column, so
  // this stays the same simple shape the pages already build.
  const payload = rows.map((row) =>
    columns.map((column) => {
      const value = row[column.key]
      return value === null || value === undefined ? "" : String(value)
    })
  )

  try {
    await invoke("write_xlsx", {
      path,
      sheetName: sheetName ?? "Sheet1",
      columns: columns.map(({ label, kind }) => ({
        label,
        kind: kind ?? "text",
      })),
      rows: payload,
    })
    toast.success(`Exported ${rows.length} row(s) to Excel`)
  } catch (err) {
    toast.error(`Could not export: ${err}`)
  }
}
