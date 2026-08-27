import type {
  CustomerListItem,
  FinanceAccountListItem,
  LedgerEntry,
} from "@/lib/types"
import { exportRowsToXlsx } from "@/lib/export"
import {
  exportColumnsFor,
  formatCollectionDayForExport,
} from "@/lib/import-schemas"

/**
 * Turning records into export rows, in one place.
 *
 * The Customers, Finance and Payments pages each export their own visible
 * rows, and the "delete this user" flow in Settings exports everything as a
 * last chance to keep a copy. Both go through these functions so a backup
 * taken on the way out is identical to one taken from the page — and so the
 * round trip back through the import wizard only has to hold true once.
 */

export function customerExportRows(customers: CustomerListItem[]) {
  return customers.map((c) => ({
    customer_code: c.customer_code,
    name: c.name,
    phone: c.phone,
    whatsapp_phone: c.whatsapp_phone,
    alternate_phone: c.alternate_phone,
    address: c.address,
    occupation: c.occupation,
    notes: c.notes,
  }))
}

/** The customer goes out as their *code* so re-importing resolves to the
 * same person even when two customers share a name. */
export function financeExportRows(accounts: FinanceAccountListItem[]) {
  return accounts.map((a) => ({
    finance_code: a.finance_code,
    customer_ref: a.customer_code,
    principal_amount: a.principal_amount / 100,
    interest_amount: a.interest_amount / 100,
    collection_frequency: a.collection_frequency,
    collection_day: formatCollectionDayForExport(
      a.collection_frequency,
      a.collection_day
    ),
    start_date: a.start_date,
    expected_completion_date: a.expected_completion_date,
    notes: a.notes,
  }))
}

/** Mode and type go out as their stored values ("cash", "bank_transfer")
 * rather than their display labels, so re-importing matches them without
 * any translation. */
export function paymentExportRows(ledger: LedgerEntry[]) {
  return ledger.map((e) => ({
    payment_code: e.payment_code,
    finance_ref: e.finance_code,
    amount: e.amount / 100,
    payment_type: e.payment_type,
    payment_mode: e.payment_mode,
    payment_date: e.payment_date,
    notes: e.notes,
  }))
}

export function exportCustomers(customers: CustomerListItem[]) {
  return exportRowsToXlsx(
    "customers",
    exportColumnsFor("customer"),
    customerExportRows(customers),
    "Customers"
  )
}

export function exportFinanceAccounts(accounts: FinanceAccountListItem[]) {
  return exportRowsToXlsx(
    "finance-accounts",
    exportColumnsFor("finance"),
    financeExportRows(accounts),
    "Finance accounts"
  )
}

export function exportPayments(ledger: LedgerEntry[]) {
  return exportRowsToXlsx(
    "payments",
    exportColumnsFor("payment"),
    paymentExportRows(ledger),
    "Payments"
  )
}
