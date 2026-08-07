BEGIN;

CREATE TABLE IF NOT EXISTS share_publish_tokens (
  id uuid PRIMARY KEY,
  name varchar(100) NOT NULL,
  token_hash char(64) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'active',
  expires_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('active', 'revoked'))
);

CREATE TABLE IF NOT EXISTS share_publish_access_requests (
  id uuid PRIMARY KEY,
  client_name varchar(100) NOT NULL,
  requester_ip varchar(80),
  claim_token_hash char(64) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'pending',
  publish_token_id uuid REFERENCES share_publish_tokens(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  reviewed_at timestamptz,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('pending', 'approved', 'claimed', 'rejected', 'expired'))
);

ALTER TABLE share_rooms
  ADD COLUMN IF NOT EXISTS publish_access_token_id uuid REFERENCES share_publish_tokens(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS share_publish_access_requests_status_idx
  ON share_publish_access_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS share_publish_tokens_status_idx
  ON share_publish_tokens(status, created_at DESC);

CREATE INDEX IF NOT EXISTS share_rooms_publish_access_token_idx
  ON share_rooms(publish_access_token_id);

COMMIT;
