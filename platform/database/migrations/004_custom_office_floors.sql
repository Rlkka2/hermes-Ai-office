BEGIN;

CREATE TABLE IF NOT EXISTS office_floors (
  id uuid PRIMARY KEY,
  floor_index integer NOT NULL UNIQUE CHECK (floor_index BETWEEN 0 AND 99),
  code varchar(20) NOT NULL,
  name varchar(80) NOT NULL,
  description varchar(200) NOT NULL DEFAULT '',
  theme varchar(40) NOT NULL DEFAULT 'execution',
  layout jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code)
);

CREATE TABLE IF NOT EXISTS office_employee_assignments (
  session_id uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  floor_id uuid NOT NULL REFERENCES office_floors(id) ON DELETE RESTRICT,
  seat_id varchar(80) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (floor_id, seat_id)
);

CREATE INDEX IF NOT EXISTS office_employee_assignments_floor_idx
  ON office_employee_assignments(floor_id);

CREATE OR REPLACE FUNCTION make_default_office_layout(selected_theme text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  WITH seat_values(id, label, x, y, employee_y, entry_node_id) AS (
    VALUES
      ('seat-01','01',16.0,26.0,35.0,'aisle-1'),
      ('seat-02','02',29.5,26.0,35.0,'aisle-2'),
      ('seat-03','03',43.0,26.0,35.0,'aisle-3'),
      ('seat-04','04',56.5,26.0,35.0,'aisle-4'),
      ('seat-05','05',16.0,62.0,53.0,'aisle-1'),
      ('seat-06','06',29.5,62.0,53.0,'aisle-2'),
      ('seat-07','07',43.0,62.0,53.0,'aisle-3'),
      ('seat-08','08',56.5,62.0,53.0,'aisle-4')
  ),
  zone_values(theme, id, kind, label, x, y, employee_x, employee_y, entry_node_id) AS (
    VALUES
      ('execution','terminal','terminal','终端工作台',84.0,23.0,77.0,25.0,'zone-top'),
      ('execution','archive','archive','工作资料库',84.0,50.0,77.0,52.0,'zone-middle'),
      ('execution','database','database','数据机房',84.0,77.0,77.0,79.0,'zone-bottom'),
      ('research','browser','browser','网络研究室',84.0,23.0,77.0,25.0,'zone-top'),
      ('research','reasoning','reasoning','推理实验室',84.0,50.0,77.0,52.0,'zone-middle'),
      ('research','database','database','知识索引库',84.0,77.0,77.0,79.0,'zone-bottom'),
      ('collaboration','approval','approval','审批办公室',84.0,23.0,77.0,25.0,'zone-top'),
      ('collaboration','collaboration','collaboration','协作会议室',84.0,50.0,77.0,52.0,'zone-middle'),
      ('collaboration','tools','tools','通用工具库',84.0,77.0,77.0,79.0,'zone-bottom')
  )
  SELECT jsonb_build_object(
    'schemaVersion', 1,
    'background', jsonb_build_object(
      'color', CASE selected_theme WHEN 'research' THEN '#e8edf0' WHEN 'collaboration' THEN '#eeebe7' ELSE '#e8ece8' END,
      'grid', true
    ),
    'seats', (SELECT jsonb_agg(jsonb_build_object(
      'id', id, 'label', label, 'x', x, 'y', y, 'width', 9, 'height', 13,
      'employeePosition', jsonb_build_object('x', x, 'y', employee_y), 'entryNodeId', entry_node_id
    ) ORDER BY id) FROM seat_values),
    'zones', (SELECT jsonb_agg(jsonb_build_object(
      'id', id, 'kind', kind, 'label', label, 'x', x, 'y', y, 'width', 16, 'height', 16,
      'employeePosition', jsonb_build_object('x', employee_x, 'y', employee_y), 'entryNodeId', entry_node_id
    ) ORDER BY y) FROM zone_values WHERE theme = selected_theme),
    'obstacles', '[]'::jsonb,
    'pathNodes', jsonb_build_array(
      jsonb_build_object('id','aisle-1','x',16,'y',44),
      jsonb_build_object('id','aisle-2','x',29.5,'y',44),
      jsonb_build_object('id','aisle-3','x',43,'y',44),
      jsonb_build_object('id','aisle-4','x',56.5,'y',44),
      jsonb_build_object('id','hub','x',70,'y',44),
      jsonb_build_object('id','zone-top','x',70,'y',25),
      jsonb_build_object('id','zone-middle','x',70,'y',52),
      jsonb_build_object('id','zone-bottom','x',70,'y',79)
    ),
    'pathEdges', jsonb_build_array(
      jsonb_build_object('id','edge-1','from','aisle-1','to','aisle-2'),
      jsonb_build_object('id','edge-2','from','aisle-2','to','aisle-3'),
      jsonb_build_object('id','edge-3','from','aisle-3','to','aisle-4'),
      jsonb_build_object('id','edge-4','from','aisle-4','to','hub'),
      jsonb_build_object('id','edge-5','from','hub','to','zone-top'),
      jsonb_build_object('id','edge-6','from','hub','to','zone-middle'),
      jsonb_build_object('id','edge-7','from','zone-middle','to','zone-bottom')
    )
  );
$$;

INSERT INTO office_floors(id, floor_index, code, name, description, theme, layout)
VALUES
  ('10000000-0000-4000-8000-000000000001', 0, 'F1', '执行中心', '终端、文件与数据任务', 'execution', make_default_office_layout('execution')),
  ('10000000-0000-4000-8000-000000000002', 1, 'F2', '研究中心', '浏览、检索与模型思考', 'research', make_default_office_layout('research')),
  ('10000000-0000-4000-8000-000000000003', 2, 'F3', '协作中心', '审批、子 Agent 与协作', 'collaboration', make_default_office_layout('collaboration'))
ON CONFLICT (id) DO NOTHING;

INSERT INTO office_floors(id, floor_index, code, name, description, theme, layout)
SELECT
  gen_random_uuid(), source.floor_index, 'F' || (source.floor_index + 1),
  '办公楼层 ' || (source.floor_index + 1), '从原有座位配置迁移', 'execution',
  make_default_office_layout('execution')
FROM (SELECT DISTINCT floor_index FROM office_seat_assignments WHERE floor_index > 2) source
ON CONFLICT (floor_index) DO NOTHING;

INSERT INTO office_employee_assignments(session_id, floor_id, seat_id, updated_at)
SELECT assignment.session_id, floor.id,
  'seat-' || lpad((assignment.seat_index + 1)::text, 2, '0'), assignment.updated_at
FROM office_seat_assignments assignment
JOIN office_floors floor ON floor.floor_index = assignment.floor_index
ON CONFLICT (session_id) DO NOTHING;

DROP FUNCTION make_default_office_layout(text);

COMMIT;
