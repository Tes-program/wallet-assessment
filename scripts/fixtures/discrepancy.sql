-- Deliberately breaks the books, to demonstrate reconciliation. THROWAWAY DATABASES ONLY:
-- the bad transfer cannot be deleted afterwards. Needs at least two wallets.
BEGIN;
-- 1. A balance changed without a ledger entry.
UPDATE wallets SET balance = balance + 5000 WHERE id = (SELECT id FROM wallets ORDER BY id LIMIT 1);
-- 2. A transfer with no ledger entries at all.
INSERT INTO transactions (type, reference, source_wallet_id, destination_wallet_id, amount)
SELECT 'transfer', 'FIXTURE-' || gen_random_uuid(), a.id, b.id, 1000
FROM (SELECT id FROM wallets ORDER BY id LIMIT 1) a,
     (SELECT id FROM wallets ORDER BY id OFFSET 1 LIMIT 1) b;
COMMIT;
