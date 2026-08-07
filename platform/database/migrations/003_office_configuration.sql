BEGIN;

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS employee_name varchar(80) NULL;

CREATE TABLE IF NOT EXISTS office_seat_assignments (
  session_id uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  floor_index integer NOT NULL CHECK (floor_index BETWEEN 0 AND 99),
  seat_index integer NOT NULL CHECK (seat_index BETWEEN 0 AND 7),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (floor_index, seat_index)
);

WITH unassigned AS (
  SELECT
    s.id,
    row_number() OVER (ORDER BY s.started_at, s.id) - 1 AS position,
    GREATEST(3, CEIL(count(*) OVER ()::numeric / 8)::integer) AS floor_count
  FROM sessions s
  LEFT JOIN office_seat_assignments assignment ON assignment.session_id = s.id
  WHERE assignment.session_id IS NULL
)
INSERT INTO office_seat_assignments(session_id, floor_index, seat_index)
SELECT
  id,
  (position % floor_count)::integer,
  FLOOR(position::numeric / floor_count)::integer
FROM unassigned
ON CONFLICT DO NOTHING;

COMMIT;
