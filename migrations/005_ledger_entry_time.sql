-- now() is when a database transaction began, so one that waited for a lock could
-- commit an entry dated before entries already shown, and history pages would skip it.
-- clock_timestamp() is read as the row is written, while the wallet lock is held.
ALTER TABLE ledger_entries ALTER COLUMN created_at SET DEFAULT clock_timestamp();
