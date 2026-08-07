BEGIN;

CREATE TABLE IF NOT EXISTS office_share_server_credentials (
  server_url varchar(500) PRIMARY KEY,
  client_name varchar(100) NOT NULL,
  request_id uuid NOT NULL,
  claim_token text NOT NULL,
  access_token text,
  status varchar(20) NOT NULL DEFAULT 'pending',
  last_error varchar(500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('pending', 'approved', 'claimed', 'rejected', 'expired', 'revoked', 'error'))
);

COMMIT;
