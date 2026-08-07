BEGIN;

CREATE TABLE IF NOT EXISTS share_rooms (
  id uuid PRIMARY KEY,
  name varchar(100) NOT NULL,
  description varchar(300) NOT NULL DEFAULT '',
  publish_token_hash char(64) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  publisher_online boolean NOT NULL DEFAULT false,
  floor jsonb,
  package_version varchar(30),
  package_sha256 char(64),
  last_publisher_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS share_room_assets (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES share_rooms(id) ON DELETE CASCADE,
  asset_id varchar(80) NOT NULL,
  file_name varchar(160) NOT NULL,
  mime_type varchar(80) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 char(64) NOT NULL,
  storage_path varchar(400) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(room_id, asset_id)
);

CREATE TABLE IF NOT EXISTS share_room_agents (
  room_id uuid NOT NULL REFERENCES share_rooms(id) ON DELETE CASCADE,
  public_employee_id varchar(80) NOT NULL,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(room_id, public_employee_id)
);

CREATE INDEX IF NOT EXISTS share_room_agents_room_idx ON share_room_agents(room_id);

COMMIT;
