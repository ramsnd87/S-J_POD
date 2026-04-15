CREATE TABLE IF NOT EXISTS settings_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_no BIGSERIAL NOT NULL UNIQUE,
  settings_json JSONB NOT NULL,
  changed_by TEXT,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  assignment_type TEXT NOT NULL CHECK (assignment_type IN ('PRIORITY', 'ALLOW', 'MUTE')),
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS system_errors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  component TEXT NOT NULL,
  severity TEXT NOT NULL,
  error_code TEXT,
  error_text TEXT NOT NULL,
  context_json JSONB,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
