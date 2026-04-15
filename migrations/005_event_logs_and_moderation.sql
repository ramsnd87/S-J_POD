ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'ALLOW',
  ADD COLUMN IF NOT EXISTS moderation_reason TEXT,
  ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'messages_moderation_status_check'
  ) THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_moderation_status_check
      CHECK (moderation_status IN ('ALLOW', 'REVIEW', 'BLOCK', 'JACK_MENTION'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS event_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id TEXT,
  component TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARN', 'ERROR')),
  message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  queue_item_id UUID REFERENCES queue_items(id) ON DELETE SET NULL,
  context_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_event_logs_channel_created
  ON event_logs(channel_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_event_logs_type_created
  ON event_logs(event_type, created_at DESC);
