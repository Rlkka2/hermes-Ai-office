BEGIN;

CREATE TABLE IF NOT EXISTS office_floor_publications (
  floor_id uuid PRIMARY KEY REFERENCES office_floors(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  server_url varchar(500) NOT NULL,
  room_id uuid NOT NULL,
  publish_token text NOT NULL,
  connection_status varchar(20) NOT NULL DEFAULT 'disabled',
  viewer_url varchar(700),
  last_error varchar(500),
  last_connected_at timestamptz,
  last_package_version integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (connection_status IN ('disabled','connecting','online','offline','error'))
);

CREATE INDEX IF NOT EXISTS office_floor_publications_enabled_idx
  ON office_floor_publications(enabled)
  WHERE enabled = true;

COMMIT;
