-- Interest is collected upfront at loan issuance, outside the app's payment
-- ledger, so it was never actually collectable through the schedule. Recompute
-- the view so `total_payable`/`outstanding_balance` reflect principal only —
-- interest_amount stays on finance_accounts as its own informational figure.
DROP VIEW finance_account_balances;

CREATE VIEW finance_account_balances AS
SELECT
    fa.id AS finance_account_id,
    fa.principal_amount AS total_payable,
    COALESCE(SUM(p.amount), 0) AS amount_collected,
    fa.principal_amount - COALESCE(SUM(p.amount), 0) AS outstanding_balance
FROM finance_accounts fa
LEFT JOIN payments p ON p.finance_account_id = fa.id
GROUP BY fa.id;
