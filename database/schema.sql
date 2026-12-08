CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  plan_code text NOT NULL DEFAULT 'free' CHECK (plan_code IN ('free', 'plus', 'pro', 'team', 'institution', 'enterprise')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  google_sub text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub text UNIQUE;

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'owner' CHECK (role IN ('viewer', 'editor', 'admin', 'owner')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE IF NOT EXISTS presentations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users(id),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'poll' CHECK (kind IN ('presentation', 'quiz', 'poll')),
  theme jsonb NOT NULL DEFAULT '{"font":"sans","size":"medium","accent":"blue"}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE presentations ADD COLUMN IF NOT EXISTS theme jsonb NOT NULL DEFAULT '{"font":"sans","size":"medium","accent":"blue"}'::jsonb;

CREATE TABLE IF NOT EXISTS presentation_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  presentation_id uuid NOT NULL UNIQUE REFERENCES presentations(id) ON DELETE CASCADE,
  filename text NOT NULL,
  pdf_data bytea,
  page_count integer NOT NULL CHECK (page_count > 0),
  original_data bytea,
  mime_type text NOT NULL DEFAULT 'application/pdf',
  render_type text NOT NULL DEFAULT 'pdf' CHECK (render_type IN ('pdf', 'image', 'text')),
  pptx_data bytea,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE presentation_files ALTER COLUMN pdf_data DROP NOT NULL;
ALTER TABLE presentation_files ADD COLUMN IF NOT EXISTS original_data bytea;
ALTER TABLE presentation_files ADD COLUMN IF NOT EXISTS mime_type text NOT NULL DEFAULT 'application/pdf';
ALTER TABLE presentation_files ADD COLUMN IF NOT EXISTS render_type text NOT NULL DEFAULT 'pdf';
ALTER TABLE presentation_files ADD COLUMN IF NOT EXISTS pptx_data bytea;
ALTER TABLE presentation_files DROP CONSTRAINT IF EXISTS presentation_files_render_type_check;
ALTER TABLE presentation_files ADD CONSTRAINT presentation_files_render_type_check
  CHECK (render_type IN ('pdf', 'image', 'text'));

CREATE TABLE IF NOT EXISTS slides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  presentation_id uuid NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
  sort_order integer NOT NULL DEFAULT 0,
  type text NOT NULL DEFAULT 'multiple_choice'
    CHECK (type IN ('multiple_choice', 'quiz', 'word_cloud', 'open_text', 'scale', 'content', 'qa')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  settings jsonb NOT NULL DEFAULT '{"options":[]}'::jsonb,
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (presentation_id, sort_order)
);
ALTER TABLE slides DROP CONSTRAINT IF EXISTS slides_type_check;
ALTER TABLE slides ADD CONSTRAINT slides_type_check
  CHECK (type IN ('multiple_choice', 'quiz', 'word_cloud', 'open_text', 'scale', 'content', 'qa'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'presentations' AND column_name = 'kind'
  ) THEN
    ALTER TABLE presentations ADD COLUMN kind text NOT NULL DEFAULT 'poll';
    UPDATE presentations p SET kind = CASE
      WHEN EXISTS (SELECT 1 FROM slides s WHERE s.presentation_id = p.id AND s.type = 'content') THEN 'presentation'
      WHEN EXISTS (SELECT 1 FROM slides s WHERE s.presentation_id = p.id AND s.type = 'quiz') THEN 'quiz'
      ELSE 'poll'
    END;
  END IF;
END $$;
UPDATE presentations SET kind = 'poll' WHERE kind = 'survey';
ALTER TABLE presentations DROP CONSTRAINT IF EXISTS presentations_kind_check;
ALTER TABLE presentations ADD CONSTRAINT presentations_kind_check
  CHECK (kind IN ('presentation', 'quiz', 'poll'));

CREATE TABLE IF NOT EXISTS live_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  presentation_id uuid NOT NULL REFERENCES presentations(id),
  join_code char(6) NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'paused', 'ended')),
  current_slide_index integer NOT NULL DEFAULT 0 CHECK (current_slide_index >= 0),
  slide_started_at timestamptz NOT NULL DEFAULT now(),
  is_locked boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
ALTER TABLE live_sessions ADD COLUMN IF NOT EXISTS slide_started_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS live_sessions_presentation_started_idx
  ON live_sessions (presentation_id, started_at DESC);
CREATE INDEX IF NOT EXISTS live_sessions_active_code_idx
  ON live_sessions (join_code) WHERE status IN ('live', 'paused');
CREATE UNIQUE INDEX IF NOT EXISTS live_sessions_one_active_per_presentation_idx
  ON live_sessions (presentation_id) WHERE status IN ('live', 'paused');

CREATE TABLE IF NOT EXISTS participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES live_sessions(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  nickname text NOT NULL DEFAULT 'Participant',
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, device_id)
);
ALTER TABLE participants ADD COLUMN IF NOT EXISTS nickname text;
UPDATE participants SET nickname = 'Participant' WHERE nickname IS NULL OR btrim(nickname) = '';
ALTER TABLE participants ALTER COLUMN nickname SET DEFAULT 'Participant';
ALTER TABLE participants ALTER COLUMN nickname SET NOT NULL;

CREATE TABLE IF NOT EXISTS responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES live_sessions(id) ON DELETE CASCADE,
  slide_id uuid NOT NULL REFERENCES slides(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  value_json jsonb NOT NULL,
  is_correct boolean,
  points integer NOT NULL DEFAULT 0 CHECK (points >= 0),
  response_time_ms integer CHECK (response_time_ms IS NULL OR response_time_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (slide_id, participant_id)
);
ALTER TABLE responses ADD COLUMN IF NOT EXISTS is_correct boolean;
ALTER TABLE responses ADD COLUMN IF NOT EXISTS points integer NOT NULL DEFAULT 0;
ALTER TABLE responses ADD COLUMN IF NOT EXISTS response_time_ms integer;

CREATE INDEX IF NOT EXISTS responses_session_slide_idx ON responses (session_id, slide_id);
CREATE INDEX IF NOT EXISTS responses_quiz_score_idx ON responses (session_id, participant_id, points DESC);

INSERT INTO workspaces (id, name, slug, plan_code)
VALUES ('00000000-0000-4000-8000-000000000001', 'My workspace', 'my-workspace', 'free')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO users (id, email, display_name)
VALUES ('00000000-0000-4000-8000-000000000002', 'demo@pollroom.app', 'Alex Morgan')
ON CONFLICT (email) DO NOTHING;

INSERT INTO workspace_members (workspace_id, user_id, role)
SELECT '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'owner'
WHERE NOT EXISTS (
  SELECT 1 FROM workspace_members
  WHERE workspace_id = '00000000-0000-4000-8000-000000000001'
    AND user_id = '00000000-0000-4000-8000-000000000002'
);

INSERT INTO presentations (id, workspace_id, owner_id, title, description, status)
VALUES (
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  'Team town hall',
  'A quick pulse check for the next all-hands.',
  'published'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO slides (id, presentation_id, sort_order, type, title, settings)
VALUES (
  '00000000-0000-4000-8000-000000000004',
  '00000000-0000-4000-8000-000000000003',
  0,
  'multiple_choice',
  'How are you feeling about this week?',
  '{"options":["Energized","Doing okay","Could use a reset"]}'::jsonb
)
ON CONFLICT (id) DO NOTHING;
