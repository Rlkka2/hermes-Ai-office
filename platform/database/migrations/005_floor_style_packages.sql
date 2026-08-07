BEGIN;

ALTER TABLE office_floors
  ADD COLUMN IF NOT EXISTS package_id varchar(100),
  ADD COLUMN IF NOT EXISTS package_name varchar(100),
  ADD COLUMN IF NOT EXISTS package_version varchar(30),
  ADD COLUMN IF NOT EXISTS package_author varchar(80),
  ADD COLUMN IF NOT EXISTS package_description varchar(300);

UPDATE office_floors
SET package_id = COALESCE(package_id, 'local.floor.' || id::text),
    package_name = COALESCE(package_name, name),
    package_version = COALESCE(package_version, '1.0.0'),
    package_author = COALESCE(package_author, 'Local workspace'),
    package_description = COALESCE(package_description, description);

ALTER TABLE office_floors
  ALTER COLUMN package_id SET NOT NULL,
  ALTER COLUMN package_name SET NOT NULL,
  ALTER COLUMN package_version SET NOT NULL,
  ALTER COLUMN package_author SET NOT NULL,
  ALTER COLUMN package_description SET NOT NULL;

CREATE TABLE IF NOT EXISTS office_floor_assets (
  id uuid PRIMARY KEY,
  floor_id uuid NOT NULL REFERENCES office_floors(id) ON DELETE CASCADE,
  asset_id varchar(80) NOT NULL,
  file_name varchar(160) NOT NULL,
  mime_type varchar(80) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 char(64) NOT NULL,
  storage_path varchar(300) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (floor_id, asset_id),
  UNIQUE (floor_id, sha256)
);

CREATE INDEX IF NOT EXISTS office_floor_assets_floor_idx
  ON office_floor_assets(floor_id);

COMMIT;
