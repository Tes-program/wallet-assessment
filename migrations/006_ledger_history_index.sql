-- Matches the history query: one wallet, newest first, keyset on (created_at, id).
-- Measurements are in docs/PERFORMANCE.md.
CREATE INDEX ledger_entries_wallet_history_idx
  ON ledger_entries (wallet_id, created_at DESC, id DESC)
  WHERE wallet_id IS NOT NULL;
