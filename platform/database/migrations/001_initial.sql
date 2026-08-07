BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  username varchar(80) NOT NULL UNIQUE,
  email varchar(255) NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS machine_credentials (
  id uuid PRIMARY KEY,
  owner_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
  machine_id varchar(255) NOT NULL UNIQUE,
  display_name varchar(120) NOT NULL,
  token_hash char(64) NOT NULL,
  signing_secret text NULL,
  enabled boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY,
  machine_credential_id uuid NOT NULL REFERENCES machine_credentials(id) ON DELETE RESTRICT,
  source_machine_id varchar(255) NOT NULL,
  external_session_id varchar(255) NOT NULL,
  status varchar(40) NOT NULL DEFAULT 'active',
  model varchar(120) NULL,
  platform varchar(80) NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NULL,
  last_heartbeat timestamptz NOT NULL,
  api_call_count bigint NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cache_read_tokens bigint NOT NULL DEFAULT 0,
  cache_write_tokens bigint NOT NULL DEFAULT 0,
  reasoning_tokens bigint NOT NULL DEFAULT 0,
  estimated_cost_usd numeric(18, 8) NULL,
  actual_cost_usd numeric(18, 8) NULL,
  cost_status varchar(80) NULL,
  cost_source varchar(160) NULL,
  pricing_version varchar(120) NULL,
  usage_breakdown jsonb NOT NULL DEFAULT '[]'::jsonb,
  usage_updated_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(machine_credential_id, external_session_id)
);

CREATE TABLE IF NOT EXISTS runs (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  status varchar(40) NOT NULL DEFAULT 'active',
  model varchar(120) NULL,
  platform varchar(80) NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NULL,
  duration_ms integer NULL,
  inferred boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS run_events (
  event_id uuid PRIMARY KEY,
  machine_credential_id uuid NOT NULL REFERENCES machine_credentials(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id uuid NULL REFERENCES runs(id) ON DELETE CASCADE,
  external_session_id varchar(255) NOT NULL,
  event_type varchar(100) NOT NULL,
  source varchar(100) NOT NULL,
  plugin_version varchar(30) NOT NULL,
  sequence_no integer NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_run_sequence ON run_events(run_id, sequence_no, occurred_at);
CREATE INDEX IF NOT EXISTS idx_events_session_time ON run_events(session_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_payload ON run_events USING gin(payload);

CREATE TABLE IF NOT EXISTS audit_logs (
  id bigserial PRIMARY KEY,
  actor_type varchar(40) NOT NULL,
  actor_id text NOT NULL,
  action varchar(120) NOT NULL,
  target_type varchar(80) NOT NULL,
  target_id text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
