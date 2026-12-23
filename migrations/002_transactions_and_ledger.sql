CREATE TABLE transactions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type                  text NOT NULL CHECK (type IN ('transfer', 'deposit')),
  reference             text NOT NULL CHECK (length(reference) BETWEEN 1 AND 100),
  source_wallet_id      uuid REFERENCES wallets (id) ON DELETE RESTRICT,
  destination_wallet_id uuid NOT NULL REFERENCES wallets (id) ON DELETE RESTRICT,
  amount                bigint NOT NULL CHECK (amount > 0),
  created_at            timestamptz NOT NULL DEFAULT now(),
  -- A transfer has a source that differs from its destination; a deposit has none.
  CHECK (
    (type = 'transfer' AND source_wallet_id IS NOT NULL AND source_wallet_id <> destination_wallet_id)
    OR (type = 'deposit' AND source_wallet_id IS NULL)
  )
);

CREATE TABLE ledger_entries (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id uuid NOT NULL REFERENCES transactions (id) ON DELETE RESTRICT,
  wallet_id      uuid REFERENCES wallets (id) ON DELETE RESTRICT,
  system_account text CHECK (system_account = 'PAYMENTX_CLEARING'),
  direction      text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount         bigint NOT NULL CHECK (amount > 0),
  balance_after  bigint CHECK (balance_after >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Exactly one owner: a wallet or a system account.
  CHECK (num_nonnulls(wallet_id, system_account) = 1),
  -- Only wallets carry a running balance.
  CHECK ((wallet_id IS NULL) = (balance_after IS NULL)),
  UNIQUE (transaction_id, direction)
);

-- Idempotency: a reference is used once per source wallet.
CREATE UNIQUE INDEX transactions_transfer_reference_unique
  ON transactions (source_wallet_id, reference) WHERE type = 'transfer';

  CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
  END $$;

  CREATE TRIGGER transactions_append_only BEFORE UPDATE OR DELETE ON transactions
    FOR EACH ROW EXECUTE FUNCTION forbid_change();
  CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries
    FOR EACH ROW EXECUTE FUNCTION forbid_change();
