-- Initial schema for Velan Finance CRM.
--
-- Money is stored as INTEGER paise (1 rupee = 100 paise) everywhere to avoid
-- floating point rounding errors on repeated small collections.
--
-- The `payments` table is an append-only ledger and is the single source of
-- truth for money movement. Nothing here stores a mutable running balance;
-- outstanding/collected amounts are computed from `payments` by the
-- `finance_account_balances` view below. A mistaken entry is corrected with a
-- reversal row (negative amount, `reverses_payment_id` set), never an
-- UPDATE/DELETE of the original row.

PRAGMA foreign_keys = ON;

CREATE TABLE customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    whatsapp_phone TEXT,
    alternate_phone TEXT,
    address TEXT,
    occupation TEXT,
    photo_path TEXT,
    notes TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_customers_name ON customers (name);

CREATE TABLE customer_references (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL REFERENCES customers (id),
    name TEXT NOT NULL,
    relation TEXT,
    phone TEXT,
    address TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_customer_references_customer ON customer_references (customer_id);

CREATE TABLE documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL REFERENCES customers (id),
    doc_type TEXT NOT NULL,
    file_path TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_documents_customer ON documents (customer_id);

CREATE TABLE finance_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finance_code TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL REFERENCES customers (id),
    principal_amount INTEGER NOT NULL,
    interest_amount INTEGER NOT NULL DEFAULT 0,
    collection_frequency TEXT NOT NULL CHECK (collection_frequency IN ('daily', 'weekly', 'monthly')),
    installment_amount INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    expected_completion_date TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'overdue', 'closed')),
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_finance_accounts_customer ON finance_accounts (customer_id);
CREATE INDEX idx_finance_accounts_status ON finance_accounts (status);

-- One row per expected installment. Whether it was actually collected is
-- derived by joining to `payments` on `payment_schedule_id` — this table only
-- stores what can't be derived: that a due date exists, and whether it was
-- explicitly marked missed.
CREATE TABLE payment_schedule (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finance_account_id INTEGER NOT NULL REFERENCES finance_accounts (id),
    due_date TEXT NOT NULL,
    expected_amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'missed')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (finance_account_id, due_date)
);

CREATE INDEX idx_payment_schedule_finance_account ON payment_schedule (finance_account_id);
CREATE INDEX idx_payment_schedule_due_date ON payment_schedule (due_date);

CREATE TABLE payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payment_code TEXT NOT NULL UNIQUE,
    finance_account_id INTEGER NOT NULL REFERENCES finance_accounts (id),
    payment_schedule_id INTEGER REFERENCES payment_schedule (id),
    amount INTEGER NOT NULL,
    payment_type TEXT NOT NULL CHECK (payment_type IN ('full', 'partial', 'extra', 'advance', 'reversal')),
    payment_mode TEXT NOT NULL CHECK (payment_mode IN ('cash', 'upi', 'bank_transfer')),
    reverses_payment_id INTEGER REFERENCES payments (id),
    payment_date TEXT NOT NULL,
    collected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_payments_finance_account ON payments (finance_account_id);
CREATE INDEX idx_payments_schedule ON payments (payment_schedule_id);
CREATE INDEX idx_payments_date ON payments (payment_date);

-- Outstanding/collected are always derived from the payments ledger, never
-- stored, so a bad write can never leave a balance permanently wrong.
CREATE VIEW finance_account_balances AS
SELECT
    fa.id AS finance_account_id,
    fa.principal_amount + fa.interest_amount AS total_payable,
    COALESCE(SUM(p.amount), 0) AS amount_collected,
    fa.principal_amount + fa.interest_amount - COALESCE(SUM(p.amount), 0) AS outstanding_balance
FROM finance_accounts fa
LEFT JOIN payments p ON p.finance_account_id = fa.id
GROUP BY fa.id;

CREATE TABLE receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_code TEXT NOT NULL UNIQUE,
    payment_id INTEGER NOT NULL REFERENCES payments (id),
    pdf_path TEXT,
    printed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_receipts_payment ON receipts (payment_id);

CREATE TABLE reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL REFERENCES customers (id),
    finance_account_id INTEGER REFERENCES finance_accounts (id),
    reminder_type TEXT NOT NULL CHECK (reminder_type IN (
        'today_unpaid', 'overdue', 'missed_3day', 'missed_7day',
        'nearing_completion', 'completed', 'manual'
    )),
    channel TEXT NOT NULL DEFAULT 'manual' CHECK (channel IN ('whatsapp', 'sms', 'manual')),
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'dismissed')),
    scheduled_for TEXT,
    sent_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_reminders_customer ON reminders (customer_id);
CREATE INDEX idx_reminders_status ON reminders (status);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_audit_logs_entity ON audit_logs (entity_type, entity_id);
