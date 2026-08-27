# Digibill

An offline-first desktop CRM for running a local daily/weekly/monthly finance
(chit/collection) business — customers, finance accounts, collections,
receipts, dues, reminders, and reports, all stored locally with no server and
no internet dependency.

Built as a native Windows desktop app with **Tauri 2**: a React/TypeScript UI
running inside a system webview, talking over Tauri's IPC bridge to a Rust
backend, which owns a local **SQLite** database via **SQLx**.

```
React + TypeScript (UI)
        │  invoke()
        ▼
Tauri 2 IPC bridge
        │
        ▼
Rust (business logic, one module per feature)
        │  SQLx
        ▼
SQLite (single file, local disk)
```

---

## Table of contents

- [Core architectural principle](#core-architectural-principle)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Project structure](#project-structure)
- [Pages and features](#pages-and-features)
- [Database schema](#database-schema)
- [Testing](#testing)
- [Known gaps / not yet built](#known-gaps--not-yet-built)

---

## Core architectural principle

**The `payments` table is the single source of truth for money. Nothing else
stores a balance.**

`finance_accounts` never has an `outstanding_balance` or `amount_collected`
column. Those numbers are always *computed* from the payments ledger by the
`finance_account_balances` SQL view:

```sql
outstanding_balance = principal_amount - SUM(payments.amount)
```

Interest is deliberately **not** part of the payable: in this business it's
collected upfront at loan issuance, outside the app's ledger, so
`interest_amount` stays on `finance_accounts` as an informational figure
(it feeds the Interest/Profit report) rather than something the schedule
tries to collect. A balance can never drift from reality, because there is
no stored balance to drift — it's recalculated from the ledger every time
it's read.

Corrections never lose ledger history: **a payment is never deleted.** A
wrong entry can be fixed two ways — edited in place (`update_payment`,
which re-syncs the account's status against the new balance), or
**reversed**: a second payment row with `payment_type = 'reversal'` and a
negative amount, linked back to the original via `reverses_payment_id`,
leaving the original row exactly as entered. The UI disables editing or
re-reversing reversal rows themselves.

Two corollaries fall out of this and are both implemented:

- **Auto-completion.** Every time a payment is recorded, edited, or
  reversed, the finance account's `status` is re-synced against the
  *actual* balance: it flips to `completed` the moment
  `outstanding_balance <= 0`, and back to `active` if a reversal or edit
  reopens it. (`payments.rs::sync_finance_status_with_balance`)
- **Schedule regeneration on edit.** Editing a finance account's terms
  (principal, collection frequency/day, start or expected-completion date,
  collection amount) discards and regenerates its `payment_schedule` — but
  only the rows nothing has been collected against yet. Rows with a linked
  payment are left untouched for history, and the *remaining* balance is
  reflowed into a fresh schedule under the new terms.
  (`finance.rs::update_finance_account_impl`)

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| UI framework | React 19 + TypeScript | Type safety for financial data |
| Build tool | Vite 7 | Fast dev server, works natively with Tauri |
| Desktop shell | **Tauri 2** | Native Windows `.exe`, no browser/Electron overhead |
| Styling | Tailwind CSS v4 + shadcn/ui (Nova preset) | Consistent, accessible components |
| Charts | Recharts | Dashboard collection trend |
| Forms | React Hook Form + Zod | Client-side validation before hitting the DB |
| Backend | Rust + Tauri commands | No HTTP server needed for a single-PC app |
| Database | SQLite via SQLx | Local file, no install, transactional |
| Migrations | SQLx `migrate!` macro | Schema versioned from day one |
| Spreadsheets | `calamine` (read) + `rust_xlsxwriter` (write) | Real `.xlsx` both ways, and no JS spreadsheet library ([why](#excel-import-and-export)) |

No dedicated HTTP API exists — the frontend calls Rust functions directly
through Tauri's `invoke()` IPC bridge, which is the same shape as an API call
but with zero network overhead and no server process to run.

## Getting started

**Prerequisites:** Node.js 20+, Rust (stable, via `rustup`), and on Windows,
the Microsoft C++ Build Tools + WebView2 Runtime (WebView2 ships with Windows
11 by default).

```bash
npm install

# Run the full desktop app (Rust backend + React frontend, hot-reloading)
npm run tauri dev

# Frontend only, in a browser — layout/UI iteration without the Tauri
# bridge; any invoke() call will fail since there's no Rust backend behind it
npm run dev

# Production build (produces a Windows installer under src-tauri/target/release/bundle)
npm run tauri build
```

```bash
# Rust-side checks, from src-tauri/
cargo check       # type-check
cargo test        # 60 tests — see "Testing" below
```

The SQLite database lives outside the project folder, at
`%APPDATA%\com.velanfinance.crm\velan-finance.sqlite3`, and is created
automatically (with migrations applied) the first time the app runs.
Uploaded customer photos, documents, and the company logo live alongside it
under `photos/`, `documents/<customer_id>/`, and `branding/`. That layout
belongs to the **first (default) user**; each additional user (see
[Users](#users-profile-switcher)) keeps the same layout under
`profiles/<id>/`, and `profiles.json` next to the database tracks which
user is active.

Startup runs three best-effort tasks after migrations, none of which can
block launch: the scheduled auto-backup if one is due, a one-time backfill
that reflows pre-existing schedules after interest was excluded from the
payable (guarded by a `settings` flag so it never re-runs), and seeding the
default company logo on a fresh install. Switching users runs the same
three against the incoming database, since that user may not have been
opened in a long time — or ever.

## Project structure

```
src/                          React frontend
  pages/                      One file per sidebar route (see below)
  components/                 Feature dialogs/panels (forms, receipt view, ...)
  components/ui/              shadcn/ui primitives (button, table, dialog, ...)
  components/layout/          Sidebar + app shell
  lib/types.ts                TypeScript types mirroring every Rust command's
                              input/output shape
  lib/currency.ts             Paise → ₹ formatting (Intl.NumberFormat)
  lib/date.ts                 Timezone-safe "today"/date formatting (UTC-based
                              helpers land on the wrong day in IST)
  lib/schedule.ts             Mirrors the Rust collection-date math for the
                              live "N payments of ₹X" preview in the finance
                              form (backend stays the source of truth)
  lib/value-tone.ts           One place deciding what color each kind of money
                              value wears (collected=green, overdue=red, ...)
  lib/export.ts               Excel export via the native save dialog
  lib/entity-exports.ts       Record → export-row mapping for customers,
                              finance and payments, shared by their pages and
                              by the delete-user backup prompt
  lib/whatsapp.ts             wa.me link builder for reminder/receipt sharing

src-tauri/
  src/                        Rust backend, one module per feature domain
  migrations/                 Numbered SQL migrations (0001–0005 so far)
  tests/fixtures/             Hand-built spreadsheets the import parser is
                              tested against (real Excel date cells)
  capabilities/default.json   Tauri permission grants (dialog, opener scopes)
```

Each Rust module follows the same shape: a private `*_impl` function holding
the actual logic (directly unit-testable against a real in-memory SQLite
instance), and a thin `#[tauri::command]` wrapper that unwraps `State` and
maps errors to `String` for the frontend.

## Pages and features

### Dashboard (`/`)
Ten headline stat cards (total customers, active finance accounts, total
financed/collected/outstanding, today's expected/collected/pending, overdue
amount, interest/profit), a 14-day collection trend bar chart, and three live
lists: recent payments, overdue customers, and finance accounts nearing
completion. Backed by a single `get_dashboard_summary` command that
composes the same logic used by Today's Collection and Due/Overdue rather
than duplicating queries.

### Customers (`/customers`, `/customers/:id`, `/customers/deleted`)
List view with search, live active-account count, and outstanding balance
per customer. Phone is optional — a customer without a number on file can
still be added (WhatsApp reminders just won't be sendable for them).

Deleting a customer is **soft** when anything references them: a customer
with finance accounts, references, documents, or reminders on file is
hidden from the directory rather than removed (their records stay reachable
from Finance/Payments/Receipts), and can be restored from the Deleted
customers page. A customer nothing references is hard-deleted.

The detail page covers every field from the spec:
- **Overview** — name, phone/WhatsApp/alternate phone, address, notes
- **Photo** — uploaded via the native file picker, copied into the app's
  data directory, shown inline via a base64 data URL (no filesystem asset
  scope needed)
- **Documents** — ID/document attachments with the same copy-on-upload
  pattern, plus an **Open** action that launches the file in its OS default
  application
- **References** — guarantor/reference contacts (name, relation, phone,
  address)
- **Finance history** and **Payment history** — every finance account and
  every ledger entry for this customer, filtered server-side

### Finance (`/finance`, `/finance/:id`)
Create and edit finance accounts. Terms are **date-driven**: pick the
principal, interest (informational — collected upfront, see above),
collection frequency, start and expected-completion dates, and for
weekly/monthly accounts a specific **collection day** (a weekday, or a
day-of-month clamped at short months). The number of installments falls out
of how many collection dates fit in that range; the per-installment amount
defaults to an even split (overridable), with the last installment sized to
the exact remainder rather than overshooting the total payable. The form
shows a live "N payments of ₹X" preview via `lib/schedule.ts`, which
mirrors the Rust date math exactly. Creating an account generates its full
`payment_schedule` immediately.

Tabs switch the list between **All** accounts and **Today / This week /
This month** period views (`get_finance_period_summary`), each showing what
was collected on every matching-frequency account within that period. Every
account links to a detail page (`/finance/:id`) with its summary and full
ledger, shown oldest-first the way a paper ledger reads. A "Record payment"
action opens the same payment dialog used elsewhere.

### Today's Collection (`/today`)
The flagship operational screen. Shows every installment due *today*
(joined against `payment_schedule`), with Expected/Collected/Pending/Progress
stats and a per-customer Paid/Collect list. "Collect" opens a payment dialog
pre-filled with the exact remaining amount on that installment and links the
resulting payment back to its schedule row via `payment_schedule_id`.

### Payments (`/payments`)
The global ledger: every payment and reversal, in order, with
previous-balance / received / new-balance computed via a SQL window function
over `payments` partitioned by finance account. An "Edit" action corrects a
payment in place (amount, type, mode, date, notes — status re-syncs
automatically); a "Reverse" action opens a confirmation dialog and inserts
a reversal row rather than touching the original. Both are disabled on
reversal rows, and Reverse is disabled once a payment has already been
reversed. Export and import share the same columns here as elsewhere (see
[Excel import and export](#excel-import-and-export)); reversal rows appear
in an export but are refused on the way back in, since a reversal only
exists against the payment it cancels.

### Due / Overdue (`/due`)
Aggregates missed installments **per finance account** (not per row): each
overdue customer shows their *oldest* unpaid due date, the total amount
missed across all missed installments, and days overdue counted from that
oldest installment — the standard "how late is this customer" convention.
Bucketed into 1–3 / 4–7 / 8+ days overdue. "Pay" targets the oldest unpaid
installment specifically; "Remind" opens a prefilled WhatsApp message via
`wa.me`.

### Receipts (`/receipts`)
Every payment auto-generates a receipt row (`receipts.rs`, inside the same
transaction as the payment insert). The receipts list shows all of them;
"View" opens a formatted receipt (company header, previous/received/
remaining balance, timestamp, mode) with **Print / Save PDF** — which just
calls `window.print()`, since Windows' native print dialog already offers
"Microsoft Print to PDF" as a destination — and **WhatsApp**, which opens a
`wa.me` chat with the details as prefilled text *and* copies a PNG image of
the receipt to the clipboard (rendered via `html-to-image`) for pasting
into the chat, since `wa.me` links can't attach media.

### Reports (`/reports`)
One report-type selector driving a generic column-based table, covering all
13 report types from the original spec:

| Report | Source |
|---|---|
| Today's Collection | `get_todays_collection` |
| Daily / Weekly / Monthly / Date-range Collection | `get_collection_report` (grouped by day/week/month via SQLite `strftime`) |
| Customer Statement / Finance Statement | `list_ledger` filtered by customer or account |
| Outstanding Report | `list_finance_accounts`, filtered to `outstanding_balance > 0` |
| Overdue Report | `get_due_overdue` |
| Completed Finance | `list_completed_finance` |
| Interest / Profit Report | `get_interest_profit_report` |
| Cash vs UPI | `get_cash_vs_upi_report` |
| Payment History | `list_ledger` (unfiltered) |

Every report supports **Excel export** and **Print**. Money columns are
already flagged for display, so they're written as real numbers; ISO date
values are detected and written as real dates. Both mean a report can be
summed, sorted and filtered in Excel without cleaning it up first.

### Reminders (`/reminders`)
Six tabs: **Today's unpaid**, **Overdue**, **Nearing completion**,
**Completed** (each with a category-appropriate prefilled WhatsApp
message), **Manual** — free-form reminders backed by the `reminders` table,
with Send/Dismiss actions — and **Scheduled**, which holds manual reminders
whose optional `scheduled_for` date is still in the future (they move to
Manual once due). The computed categories are *live views* over current
data, not persisted snapshots; only manual reminders are actually stored as
rows.

### Settings (`/settings`)
Three areas, all backed by the generic key-value `settings` table (clearing
a field deletes its row rather than leaving stale data behind):

- **Company info** — name, address, phone, and logo, used as the header on
  printed receipts and in the sidebar. A default logo is seeded on first
  run; saving dispatches a window event so the sidebar refreshes
  immediately without a shared state store.
- **Backup** — pick a backup folder, run **Backup now**, and enable
  auto-backup on a chosen interval (in days), checked once at every app
  launch. Backups use SQLite's `VACUUM INTO` — a single consistent,
  compacted snapshot file, safer than copying the raw database file, which
  can miss not-yet-checkpointed WAL data. A failed backup (e.g. an
  unplugged external drive) never blocks the app from launching.
- **Danger zone** — **Reset all data** wipes every business table back to a
  fresh-install state behind a confirmation dialog (files already saved to
  disk — photos, documents, backups — are deliberately left alone).
  **Delete user** removes the *current* user outright: its database, photos,
  documents and branding, then switches to a surviving user. The dialog
  names what is about to go, offers one-click Excel backups of Customers,
  Finance accounts and Payments first, and only enables the delete button
  once the user's own name is typed. The last remaining user can't be
  deleted — the app always has one — and that case is explained in the
  dialog rather than shown as a dead button.

Currency selection and default finance settings are not built yet — see
[Known gaps](#known-gaps--not-yet-built).

### Users (profile switcher)
A user button at the bottom of the sidebar switches between completely
separate datasets. Each user (profile) has **their own SQLite database
file** and their own photos/documents/branding folders — separate
customers, finance accounts, payments, receipts, and settings; nothing is
shared and no table has a user column. The original storage layout is
untouched: installs that predate profiles simply carry on as the first
user, byte for byte.

Which profiles exist and which is active lives in a small `profiles.json`
in the app data dir — deliberately *outside* any per-user database.

Switching is **seamless — no restart and no page reload**. The backend
opens (and migrates, if needed) the target user's database, runs the same
per-profile startup tasks a launch would, then swaps the managed pool and
profile state in place behind an `RwLock` (`db::Db` / `ProfileState`).
Every command reads the pool through `db.get()`, so no query anywhere
needs to know profiles exist. The frontend then fires
`PROFILE_SWITCHED_EVENT`: the sidebar stays mounted while the page content
remounts over the new user's data and the sidebar reloads that user's
company name and logo. A switch always lands on the dashboard, since
detail routes like `/customers/5` refer to rows belonging to the previous
user. The new active id is persisted *before* the swap, so even a crash
mid-switch simply boots into the target user. The old pool is closed with
`close()`, which lets queries already holding a connection finish first.

The menu lists five users at a time and scrolls beyond that, with the
"Users" heading and "Add user…" pinned outside the scrolling area.

"Add user…" creates a fresh migrated database that starts empty except for
the company name/address/phone and a private copy of the logo, inherited
from the current user so receipts print correctly from day one. The pencil
next to each user renames it — only the display name in `profiles.json`
changes, never the profile id, its folder, or its database, so a rename
can't touch data. Backups made by a non-default user carry the profile id
in the backup filename so several users can share one backup folder.

Deleting a user (Settings → Danger zone) has two sharp edges worth knowing:

- **It moves to the surviving user first, then deletes.** Windows won't
  remove an open file, so the doomed database has to be closed — which
  happens as a side effect of activating another profile — before its files
  can go. The registry entry is dropped before the files are, so an
  interrupted delete leaves a consistent list pointing at a user that still
  exists, with at worst some orphaned files.
- **The default user's data root *is* the app data dir**, shared with
  `profiles.json` and every other user's folder, so deleting it recursively
  would take everyone with it. Only what it actually owns is removed: its
  database (plus WAL/journal siblings), `photos/`, `documents/` and
  `branding/`. `load_registry` also only conjures the default profile when
  the list is empty, so once other users exist the default one can be
  deleted like any other and stays deleted.

### Excel import and export
Customers, Finance and Payments each have an **Export Excel** and an
**Import from Excel** button; Reports has its own export. The import is the
Select file → Preview/pick sheet → Map columns → Validate → Import flow
from the original spec, generalized into one component
(`import-wizard-dialog.tsx`) parameterized by target entity.

**Every import and export in the app is a real `.xlsx` workbook**, and all
spreadsheet handling happens in **Rust** — never in JS. The `xlsx` npm
package has two unpatched high-severity advisories (prototype pollution,
ReDoS) with no fix on the registry, and reading arbitrary spreadsheet files
is exactly that risk class, so neither side of the trip goes through it.
Reading uses `calamine` (`import.rs`), writing uses `rust_xlsxwriter`
(`export.rs`).

The reading side is deliberately dumb: it stringifies every cell into a
grid (`list_spreadsheet_sheets` / `read_spreadsheet_rows`) and leaves all
mapping, validation, and business logic on the frontend. The writing side
takes columns with a declared kind (`text`/`number`/`date`) plus rows of
stringified cells, and types the cells accordingly — amounts as numbers
that Excel can sum, dates as real dates that sort correctly and come back
as dates on re-import. A value that doesn't fit its column's kind is
written as text rather than dropped, since losing data on export would be
worse than an oddly typed cell. Exports ask where to save via the native
dialog instead of silently landing in a downloads folder.

**Import and export share one column contract.** `IMPORT_FIELD_SPECS` in
`lib/import-schemas.ts` is the single source of truth: each field's `label`
is both the CSV export header and what the wizard matches columns against,
so a file exported from Customers or Finance arrives back fully
pre-mapped — export, edit in Excel, re-import, without touching a single
dropdown. `exportColumnsFor()` builds the export column list from those
same specs, prefixed with a read-only identity column (Customer code /
Account code) that import ignores. Values are written the way the importer
reads them: amounts in rupees, dates as `YYYY-MM-DD`, frequency lowercase,
and `collection_day` as a weekday name for weekly accounts or a
day-of-month for monthly ones. Finance exports the customer's *code* rather
than their name, so re-importing resolves to the right person even when two
customers share a name.

Derived figures (outstanding, amount collected, status, installment count)
are deliberately **not** in these exports — they aren't importable, and
including them would break the round trip. The Reports page covers them:
Outstanding Report, Customer Statement, Completed Finance, and so on. The
Finance page's period tabs (Today/This week/This month) still export their
own collection-summary columns, since those are reports rather than account
records.

Matching is by header text — exact label, then field key, then a
letters-and-digits-only comparison that ignores decoration around the name.
Anything still unmatched is left on "Don't import" rather than guessed at,
and every mapping stays visible and editable before validation.
Explanatory hints ("daily, weekly or monthly") live next to the dropdown,
never in the file's header row.

Two things about that trip through Excel are worth knowing, because both
silently broke round-tripping before:

- **Headers are pure ASCII, and CSVs carry a UTF-8 BOM.** Excel picks a
  CSV's encoding from its first bytes and otherwise falls back to the
  machine's legacy codepage, which turns `₹` — and any non-Latin name — into
  mojibake, then bakes that corruption into the file when it's saved as
  `.xlsx`. The BOM fixes the data; keeping currency symbols out of the
  header row (units live in the wizard's hints instead) means a header can't
  be corrupted in the first place. The letters-and-digits fallback still
  maps files exported before this, mangled or not.
- **Dates survive whatever Excel does to them.** Opening a CSV converts
  `2026-08-08` into a real date cell, which can come back as an ISO
  *datetime* (`2026-08-08T00:00:00`) or, if the formatting is lost, as a
  bare Excel serial (`46242`). `import.rs` trims ISO datetimes to the date,
  and `normalizeDate` accepts ISO dates, ISO datetimes, `DD/MM/YYYY`, and
  serial numbers within a sane year range — while still rejecting a number
  too small to be a plausible date, so a stray value never becomes one.
  `tests/fixtures/excel-date-cell.xlsx` is a hand-built workbook holding all
  three representations, so the parser is tested against real Excel output
  rather than an assumption about it. Exports written by `export.rs` are
  read back through `import.rs` in its own tests, so the two halves are
  proven to agree.

After mapping, every row is validated client-side
(`lib/import-schemas.ts`) before anything is written:
- **Customers** — requires only a name; phone and the rest are optional
- **Finance accounts** — resolves a `customer_ref` column (name or
  `CUST-000001` code, case-insensitive) to an existing customer; amounts
  accept `₹`/commas and are converted to paise; dates accept `DD/MM/YYYY`
  as well as ISO; a collection-day column accepts a weekday name (or 0–6,
  Monday=0) for weekly accounts and a day-of-month for monthly ones
- **Payments** — resolves a `finance_ref` column against a finance code
  first, falling back to customer name *only* if that customer has exactly
  one finance account (otherwise it's flagged as ambiguous rather than
  guessing which one). Mode accepts both the stored value
  (`bank_transfer`) and how people write it ("Bank transfer"). A ledger
  export includes reversal rows, and those are rejected by name —
  a reversal only ever exists against the payment it cancels, so importing
  one as a fresh row would leave it pointing at nothing

Valid rows are imported by calling the same `create_customer` /
`create_finance_account` / `create_payment` commands used everywhere else
in the app, one row at a time — so an imported finance account still gets
its full payment schedule generated, and an imported payment still
generates a receipt and re-syncs completion status, exactly as if it had
been entered by hand.

## Database schema

SQLite, one file, migrations applied automatically on startup via SQLx's
`migrate!` macro (`src-tauri/migrations/`, five so far: the initial schema,
then collection day, interest excluded from payable, optional customer
phone, and customer soft delete). All money columns are **integer paise**
(₹1 = 100 paise) to avoid floating-point drift across many small
collections. All dates are ISO 8601 text (`YYYY-MM-DD` for dates, full
timestamp for `created_at`/`updated_at`/`collected_at`).

```
customers ──┬── customer_references   (guarantor/reference contacts)
            ├── documents              (ID/document attachments)
            └── finance_accounts ──┬── payment_schedule   (one row per installment)
                                    └── payments ──── receipts   (1:1, auto-generated)
                                         │
                                         └── payments (self-referencing: reverses_payment_id)

reminders    → customers, finance_accounts (nullable)
settings     → key/value, no FK
audit_logs   → generic entity_type/entity_id, unused by application code so far
```

| Table | Purpose |
|---|---|
| `customers` | Profile fields (phone optional), `customer_code` (e.g. `CUST-000001`), `is_active`, `is_deleted` (soft delete — see Customers) |
| `customer_references` | Guarantor/reference contacts, one-to-many per customer |
| `documents` | ID/document attachments; `file_path` points into the app data dir |
| `finance_accounts` | Principal, interest (informational), frequency + `collection_day`, start/expected-completion dates, installment amount, `status` (`active`/`completed`/`overdue`/`closed`) |
| `payment_schedule` | One row per expected installment; `status` only tracks what can't be derived (`pending`/`missed`) — whether it was *collected* is derived by joining to `payments` |
| `payments` | **The ledger.** `payment_type` (`full`/`partial`/`extra`/`advance`/`reversal`), `payment_mode` (`cash`/`upi`/`bank_transfer`), `reverses_payment_id` for corrections |
| `finance_account_balances` | *View*, not a table — `total_payable`/`amount_collected`/`outstanding_balance` derived from `payments` against principal only |
| `receipts` | One per payment, auto-created in the same transaction |
| `reminders` | `reminder_type` covers both computed categories and `manual`; only `manual` rows (optionally future-dated via `scheduled_for`) are actually written by the app today |
| `settings` | Generic key-value store: `company_*` keys, `backup_*`/`last_backup_at`, and one-time backfill flags |
| `audit_logs` | Generic entity change log table; exists in the schema, not yet written to by any command |

Code generation: `customer_code` (`CUST-000001`), `finance_code`
(`FIN-00001`), `payment_code` (`PAY-000001` / `REV-000001` for reversals),
and `receipt_code` (`RCP-20260805-001`, date + daily sequence) are all
generated from the row's own auto-increment id inside the insert transaction,
never user-supplied.

## Testing

60 Rust tests (`cargo test` from `src-tauri/`). Every database test runs
migrations against a **real in-memory SQLite database** rather than mocks,
and the spreadsheet tests use **real workbook files** rather than stubbed
parsers — so a passing test means the actual SQL ran and the actual bytes
parsed, not that a mock was called correctly.

**Money and schedules**
- Schedule generation math: collection-day targeting, last-installment
  remainder sizing, month-end clamping, and a custom collection amount that
  under- or overshoots the date range.
- Balance derivation from the ledger, and auto-completion in both
  directions (a full payment completes an account; a reversal reopens it).
- Payment corrections: an edit recomputes the balance and re-syncs status;
  a reversal never deletes or alters the original row.
- Schedule regeneration on edit — before any payment, after a partial
  collection, and edited down below what's already collected.

**Data lifecycle**
- Customer soft delete and restore, and the hard-delete path for a customer
  nothing references.
- Backup (a file is really written) and reset (autoincrement counters
  really restart).
- Migration safety: the regression test that reproduces a real bug, where
  rebuilding `customers` to drop a NOT NULL constraint failed on installs
  that already had foreign keys enforced and real child rows.

**Users (profiles)**
- A new user's database is genuinely migrated and isolated, inheriting only
  company identity and never another user's records.
- A switch lands on a different dataset, and switching back finds the first
  user's rows untouched.
- Renaming changes only the display name, never the id, folder or database.
- Deleting the **default** user removes only its own files, leaving every
  other user's data and `profiles.json` intact — the case that would
  otherwise wipe the machine.
- The last remaining user can't be deleted, and a corrupt registry file
  falls back to a working default instead of bricking startup.

**Spreadsheets, both directions**
- Reading is tested against `tests/fixtures/excel-date-cell.xlsx`, a
  hand-built workbook holding the three ways Excel represents a date (a
  styled serial, an ISO datetime, and a bare serial that lost its
  formatting) — so the parser is checked against real Excel output rather
  than an assumption about it.
- Writing is tested by reading `export.rs`'s own output back through the
  real import parser: amounts stay numbers, dates stay dates, an empty cell
  stays empty, and a value that doesn't fit its column is kept as text
  instead of vanishing.

**Frontend.** There is no committed frontend test suite. Pure logic — the
export/import column contract, header auto-mapping, date and amount
parsing — is exercised ad-hoc with `tsx` scripts (no Tauri or DOM
involved), which is how the export→import round trip was verified for all
three entities. UI behavior has been checked interactively via Chrome
DevTools Protocol driving the running app, dispatching real pointer events
at real coordinates rather than synthetic `.click()` calls (Radix listens
for pointer events, so `.click()` silently no-ops on tabs and selects).

One boundary worth knowing if you extend this:
`window.__TAURI_INTERNALS__.invoke` is non-writable and non-configurable —
Tauri deliberately prevents webview content from monkey-patching its own
IPC bridge. Flows gated behind a native OS dialog (file pickers, the export
save dialog) therefore can't be driven end to end that way; those are
covered by testing the pure logic on the frontend and the file handling on
the Rust side separately.

## Known gaps / not yet built

- **Settings** — currency selection and default finance settings are not
  built (company info and backup are — see Settings above).
- **Reminder delivery** — manual reminders can be future-dated, but nothing
  fires them automatically; the Scheduled tab is a list the user acts on,
  not a notification system.
- **Document previews** — only images get an inline preview; PDFs and other
  documents rely on "Open" launching the OS default handler rather than an
  in-app viewer.
- **WhatsApp/SMS** — Phase 1 only, per the original spec: reminders and
  receipts open a prefilled `wa.me` link in the default browser (receipts
  also copy a shareable image to the clipboard). No WhatsApp Business API
  integration.
- No production-grade error reporting/telemetry, and no automated frontend
  test suite.
# Crm
