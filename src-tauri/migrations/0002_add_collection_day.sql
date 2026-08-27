-- The specific day a collector visits for weekly/monthly accounts (e.g.
-- "every Monday" or "the 1st of each month"), independent of whatever
-- weekday/day-of-month the start date happens to fall on. NULL for daily
-- accounts, where every day is a collection day.
ALTER TABLE finance_accounts ADD COLUMN collection_day INTEGER;
