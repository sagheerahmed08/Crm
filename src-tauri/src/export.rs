//! Writing real `.xlsx` workbooks.
//!
//! Kept on the Rust side for the same reason spreadsheet *reading* is (see
//! `import.rs`): the `xlsx` npm package carries unpatched high-severity
//! advisories, so no spreadsheet handling happens in JS at all.
//!
//! The frontend passes columns with a declared kind and rows of already
//! stringified cells — the same shape it used to hand the CSV writer — and
//! this module turns them into properly typed cells. That typing is what
//! makes a file round-trip: amounts come back as numbers rather than text,
//! and dates come back as dates instead of whatever Excel decided to make
//! of a string.

use chrono::NaiveDate;
use rust_xlsxwriter::{Format, FormatAlign, Workbook};
use serde::Deserialize;

#[derive(Deserialize, Default, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum ColumnKind {
    #[default]
    Text,
    Number,
    Date,
}

#[derive(Deserialize)]
pub struct ExportColumn {
    pub label: String,
    #[serde(default)]
    pub kind: ColumnKind,
}

/// Writes `rows` to `path` as a single-sheet workbook. Cells are typed per
/// their column's kind, with anything unparseable falling back to text
/// rather than being dropped or silently zeroed — an export should never
/// lose what it was given.
pub(crate) fn write_sheet_impl(
    path: &str,
    sheet_name: &str,
    columns: &[ExportColumn],
    rows: &[Vec<String>],
) -> Result<(), String> {
    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet();

    // Excel rejects these characters in a sheet name, and a name longer
    // than 31 characters, so a report title has to be trimmed to fit.
    let safe_name: String = sheet_name
        .chars()
        .filter(|c| !matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\'))
        .take(31)
        .collect();
    if !safe_name.trim().is_empty() {
        sheet
            .set_name(safe_name.trim())
            .map_err(|e| format!("could not name the sheet: {e}"))?;
    }

    let header_format = Format::new().set_bold();
    let date_format = Format::new().set_num_format("yyyy-mm-dd");
    let number_format = Format::new()
        .set_num_format("#,##0.00")
        .set_align(FormatAlign::Right);

    for (col, column) in columns.iter().enumerate() {
        let col = col as u16;
        sheet
            .write_string_with_format(0, col, &column.label, &header_format)
            .map_err(|e| format!("could not write header: {e}"))?;

        // Roughly fit the column to its header; wide enough for dates and
        // money without the user having to drag anything.
        let width = (column.label.chars().count() as f64 + 4.0).max(12.0);
        let _ = sheet.set_column_width(col, width);
    }

    for (row_index, row) in rows.iter().enumerate() {
        let excel_row = row_index as u32 + 1;
        for (col_index, raw) in row.iter().enumerate() {
            if raw.is_empty() {
                continue;
            }
            let col = col_index as u16;
            let kind = columns.get(col_index).map(|c| c.kind).unwrap_or_default();

            let written = match kind {
                ColumnKind::Number => raw.parse::<f64>().ok().and_then(|n| {
                    sheet
                        .write_number_with_format(excel_row, col, n, &number_format)
                        .ok()
                }),
                ColumnKind::Date => NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                    .ok()
                    .and_then(|d| {
                        sheet
                            .write_date_with_format(excel_row, col, d, &date_format)
                            .ok()
                    }),
                ColumnKind::Text => None,
            };

            if written.is_none() {
                sheet
                    .write_string(excel_row, col, raw)
                    .map_err(|e| format!("could not write cell: {e}"))?;
            }
        }
    }

    // Freeze the header row so it stays put while scrolling a long export.
    let _ = sheet.set_freeze_panes(1, 0);

    workbook
        .save(path)
        .map_err(|e| format!("could not save {path}: {e}"))?;

    Ok(())
}

#[tauri::command]
pub fn write_xlsx(
    path: String,
    sheet_name: String,
    columns: Vec<ExportColumn>,
    rows: Vec<Vec<String>>,
) -> Result<(), String> {
    write_sheet_impl(&path, &sheet_name, &columns, &rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::read_sheet_rows_for_test;

    struct TempFile(std::path::PathBuf);

    impl TempFile {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "velan-export-test-{}-{tag}.xlsx",
                std::process::id()
            ));
            let _ = std::fs::remove_file(&path);
            TempFile(path)
        }
        fn as_str(&self) -> &str {
            self.0.to_str().unwrap()
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn columns() -> Vec<ExportColumn> {
        vec![
            ExportColumn {
                label: "Account code".to_string(),
                kind: ColumnKind::Text,
            },
            ExportColumn {
                label: "Principal".to_string(),
                kind: ColumnKind::Number,
            },
            ExportColumn {
                label: "Start date".to_string(),
                kind: ColumnKind::Date,
            },
            ExportColumn {
                label: "Notes".to_string(),
                kind: ColumnKind::Text,
            },
        ]
    }

    /// The whole point of writing real workbooks: what this module exports,
    /// `import.rs` must read straight back — amounts as numbers, dates as
    /// ISO dates, text untouched — with no manual fixing in between.
    #[test]
    fn exported_workbook_reads_back_through_the_importer() {
        let file = TempFile::new("roundtrip");
        let rows = vec![
            vec![
                "FIN-00001".to_string(),
                "9800".to_string(),
                "2026-08-08".to_string(),
                "Prefers UPI".to_string(),
            ],
            vec![
                "FIN-00002".to_string(),
                "1234.5".to_string(),
                "2026-09-08".to_string(),
                String::new(),
            ],
        ];

        write_sheet_impl(file.as_str(), "Finance accounts", &columns(), &rows).unwrap();

        let read_back = read_sheet_rows_for_test(file.as_str(), "Finance accounts").unwrap();
        assert_eq!(
            read_back[0],
            vec!["Account code", "Principal", "Start date", "Notes"]
        );
        assert_eq!(
            read_back[1],
            vec!["FIN-00001", "9800", "2026-08-08", "Prefers UPI"]
        );
        assert_eq!(
            read_back[2],
            vec!["FIN-00002", "1234.5", "2026-09-08", ""],
            "decimals survive and an empty cell stays empty"
        );
    }

    /// A value that doesn't fit its column's kind is still written, as text,
    /// rather than being dropped — losing data on export would be worse than
    /// an oddly typed cell.
    #[test]
    fn unparseable_values_fall_back_to_text_instead_of_vanishing() {
        let file = TempFile::new("fallback");
        let rows = vec![vec![
            "FIN-00003".to_string(),
            "not a number".to_string(),
            "not a date".to_string(),
            "kept".to_string(),
        ]];

        write_sheet_impl(file.as_str(), "Sheet1", &columns(), &rows).unwrap();

        let read_back = read_sheet_rows_for_test(file.as_str(), "Sheet1").unwrap();
        assert_eq!(
            read_back[1],
            vec!["FIN-00003", "not a number", "not a date", "kept"]
        );
    }

    /// Report titles become sheet names, and Excel refuses several
    /// characters outright as well as anything past 31 characters.
    #[test]
    fn sheet_names_are_sanitized_for_excel() {
        let file = TempFile::new("sheetname");
        write_sheet_impl(
            file.as_str(),
            "Daily/Weekly [Collection]: a very long report title",
            &columns(),
            &[],
        )
        .unwrap();

        let name = crate::import::sheet_names_for_test(file.as_str()).unwrap();
        assert_eq!(name.len(), 1);
        assert!(name[0].chars().count() <= 31, "got {:?}", name[0]);
        assert!(!name[0].contains('/') && !name[0].contains('['));
    }
}
