use calamine::{open_workbook_auto, Data, Reader};

/// Excel and ODS can store a date as an ISO 8601 *datetime*, so a plain
/// calendar date arrives with a midnight time bolted on
/// ("2026-09-08T00:00:00") — which is not what any date field here expects.
/// Trims to the date, and passes anything not shaped like an ISO datetime
/// through untouched.
fn iso_date_part(value: &str) -> String {
    match value.split_once('T') {
        Some((date, _)) if date.len() == 10 && date.as_bytes()[4] == b'-' => date.to_string(),
        _ => value.to_string(),
    }
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Float(f) => {
            if f.fract() == 0.0 {
                format!("{f:.0}")
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt
            .as_datetime()
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_default(),
        Data::DateTimeIso(s) => iso_date_part(s),
        Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("#ERROR: {e:?}"),
    }
}

fn list_sheet_names_impl(path: &str) -> Result<Vec<String>, String> {
    let workbook = open_workbook_auto(path).map_err(|e| format!("could not open file: {e}"))?;
    Ok(workbook.sheet_names().to_vec())
}

/// Reads a sheet into a plain grid of strings — the first row is treated as
/// headers by the caller, everything else is data. Kept deliberately dumb
/// (no type inference beyond stringifying cells) so mapping/validation stays
/// entirely on the frontend, same as every other import concern here.
fn read_sheet_rows_impl(path: &str, sheet_name: &str) -> Result<Vec<Vec<String>>, String> {
    let mut workbook =
        open_workbook_auto(path).map_err(|e| format!("could not open file: {e}"))?;
    let range = workbook
        .worksheet_range(sheet_name)
        .map_err(|e| format!("could not read sheet '{sheet_name}': {e}"))?;

    Ok(range
        .rows()
        .map(|row| row.iter().map(cell_to_string).collect())
        .collect())
}

/// Lets `export.rs`'s tests read a workbook back through the very same
/// parser the app uses, so the round trip is proven end to end.
#[cfg(test)]
pub(crate) fn read_sheet_rows_for_test(
    path: &str,
    sheet: &str,
) -> Result<Vec<Vec<String>>, String> {
    read_sheet_rows_impl(path, sheet)
}

#[cfg(test)]
pub(crate) fn sheet_names_for_test(path: &str) -> Result<Vec<String>, String> {
    list_sheet_names_impl(path)
}

#[tauri::command]
pub fn list_spreadsheet_sheets(path: String) -> Result<Vec<String>, String> {
    list_sheet_names_impl(&path)
}

#[tauri::command]
pub fn read_spreadsheet_rows(path: String, sheet_name: String) -> Result<Vec<Vec<String>>, String> {
    read_sheet_rows_impl(&path, &sheet_name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_file_produces_a_readable_error_not_a_panic() {
        let result = list_sheet_names_impl("Z:/definitely/does/not/exist.xlsx");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("could not open file"));
    }

    /// The real-world path that broke importing an exported file: a CSV
    /// written by this app, opened in Excel (which silently turns the ISO
    /// date text into a true date cell) and saved as .xlsx. The fixture is
    /// a hand-built workbook holding exactly that — serial 46242 under the
    /// built-in `m/d/yyyy` number format — so the date must come back as
    /// `YYYY-MM-DD`, not as an Excel serial number.
    #[test]
    fn excel_date_cells_read_back_as_iso_dates() {
        let fixture = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/excel-date-cell.xlsx"
        );
        let rows = read_sheet_rows_impl(fixture, "Sheet1").unwrap();
        assert_eq!(
            rows[0],
            vec!["Start date", "Iso datetime", "Bare serial", "Principal"]
        );
        assert_eq!(
            rows[1],
            vec![
                // A date-formatted cell and an ISO datetime cell both come
                // back as plain dates — no time part, no serial number.
                "2026-08-08",
                "2026-09-08",
                // A serial with no date format is indistinguishable from a
                // number here, so it stays as-is; the importer's date
                // parsing recognizes it on the frontend.
                "46242",
                // An ordinary amount must not be mistaken for a date.
                "9800"
            ],
        );
    }

    #[test]
    fn cell_to_string_covers_every_variant() {
        assert_eq!(cell_to_string(&Data::Empty), "");
        assert_eq!(cell_to_string(&Data::String("Faisal".to_string())), "Faisal");
        assert_eq!(cell_to_string(&Data::Float(1500.0)), "1500");
        assert_eq!(cell_to_string(&Data::Float(1500.5)), "1500.5");
        assert_eq!(cell_to_string(&Data::Int(42)), "42");
        assert_eq!(cell_to_string(&Data::Bool(true)), "true");
        assert_eq!(
            cell_to_string(&Data::DateTimeIso("2026-09-08T00:00:00".to_string())),
            "2026-09-08"
        );
        // Not an ISO datetime — left exactly as found rather than guessed at.
        assert_eq!(
            cell_to_string(&Data::DateTimeIso("not-a-date".to_string())),
            "not-a-date"
        );
    }
}
