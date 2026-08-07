BEGIN;

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS api_call_count bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS input_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS output_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS cache_read_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS cache_write_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS reasoning_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS estimated_cost_usd numeric(18, 8) NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS actual_cost_usd numeric(18, 8) NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS cost_status varchar(80) NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS cost_source varchar(160) NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS pricing_version varchar(120) NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS usage_breakdown jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS usage_updated_at timestamptz NULL;

COMMIT;
