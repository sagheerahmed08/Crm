-- Deleting a customer with finance accounts, references, documents, or
-- reminders on file must not actually remove their data (those records stay
-- reachable from Finance/Payments/Receipts) — it just hides them from the
-- customer directory. A customer with nothing referencing them elsewhere is
-- still hard-deleted, same as before.
ALTER TABLE customers ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0;
