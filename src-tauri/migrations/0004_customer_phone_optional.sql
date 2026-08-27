-- Phone was mandatory, but a customer without a number on file (WhatsApp
-- reminders just won't be sendable for them) shouldn't block adding them.
-- SQLite can't drop a NOT NULL constraint in place, so the table is rebuilt
-- per the standard 12-step schema-change procedure. Foreign key enforcement
-- is disabled by the migration runner's connection (see db.rs) rather than a
-- PRAGMA here — sqlx always runs each migration file inside a transaction,
-- and `PRAGMA foreign_keys` is a no-op once a transaction has started.
CREATE TABLE customers_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT,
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

INSERT INTO customers_new (
    id, customer_code, name, phone, whatsapp_phone, alternate_phone,
    address, occupation, photo_path, notes, is_active, created_at, updated_at
)
SELECT
    id, customer_code, name, phone, whatsapp_phone, alternate_phone,
    address, occupation, photo_path, notes, is_active, created_at, updated_at
FROM customers;

DROP TABLE customers;
ALTER TABLE customers_new RENAME TO customers;

CREATE INDEX idx_customers_name ON customers (name);
