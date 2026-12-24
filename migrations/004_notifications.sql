-- Outbox: written in the same transaction as the money, delivered later by the worker.
CREATE TABLE notification_jobs (
  -- Also the notification id the provider uses to spot duplicates. Never changes.
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES transactions (id) ON DELETE RESTRICT,
  wallet_id      uuid NOT NULL REFERENCES wallets (id) ON DELETE RESTRICT,
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'processing', 'delivered', 'dead')),
  attempts       int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- When a worker may next take the job: after a backoff, or when a lease expires.
  available_at   timestamptz NOT NULL DEFAULT now(),
  lease_token    uuid,
  last_error     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  delivered_at   timestamptz,
  UNIQUE (transaction_id, wallet_id),
  CHECK ((status = 'processing') = (lease_token IS NOT NULL))
);
CREATE INDEX notification_jobs_due_idx ON notification_jobs (available_at)
  WHERE status IN ('pending', 'processing');

CREATE TRIGGER notification_jobs_no_delete BEFORE DELETE ON notification_jobs
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER notification_jobs_no_truncate BEFORE TRUNCATE ON notification_jobs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();

-- The simulated notification provider. Stands in for another company's system;
-- it is in this database only so that its memory survives a worker crash.
CREATE TABLE sim_provider_notifications (
  notification_id uuid PRIMARY KEY,
  payload         jsonb NOT NULL,
  times_received  int NOT NULL DEFAULT 1,
  accepted_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sim_provider_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  available boolean NOT NULL DEFAULT true
);
INSERT INTO sim_provider_control DEFAULT VALUES;
