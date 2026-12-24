-- One deposit per provider reference, whatever the event id.
CREATE UNIQUE INDEX transactions_deposit_reference_unique
  ON transactions (reference) WHERE type = 'deposit';

-- Event ids that have been accepted, and the deposit each one refers to.
CREATE TABLE payment_events (
  event_id       text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 100),
  transaction_id uuid NOT NULL REFERENCES transactions (id) ON DELETE RESTRICT,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Every delivery with a valid signature, including rejected ones.
CREATE TABLE webhook_deliveries (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  body           bytea NOT NULL,
  -- 'received' that never changes means the process died while handling it.
  outcome        text NOT NULL DEFAULT 'received'
                 CHECK (outcome IN ('received', 'credited', 'duplicate', 'conflict', 'rejected', 'failed')),
  detail         text,
  event_id       text,
  reference      text,
  transaction_id uuid REFERENCES transactions (id) ON DELETE RESTRICT,
  received_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_reference_idx ON webhook_deliveries (reference);

CREATE TRIGGER payment_events_append_only BEFORE UPDATE OR DELETE ON payment_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER webhook_deliveries_no_delete BEFORE DELETE ON webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- Row triggers do not fire for TRUNCATE, so block it separately.
CREATE TRIGGER customers_no_truncate BEFORE TRUNCATE ON customers
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER wallets_no_truncate BEFORE TRUNCATE ON wallets
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER transactions_no_truncate BEFORE TRUNCATE ON transactions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payment_events_no_truncate BEFORE TRUNCATE ON payment_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER webhook_deliveries_no_truncate BEFORE TRUNCATE ON webhook_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();
