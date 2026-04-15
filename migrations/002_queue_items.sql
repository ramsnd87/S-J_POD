CREATE TABLE IF NOT EXISTS queue_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  priority_tier SMALLINT NOT NULL CHECK (priority_tier IN (0, 1)),
  arrival_seq BIGSERIAL NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED_FINAL')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  last_error_text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_queue_state_priority_arrival
  ON queue_items(state, priority_tier, arrival_seq);

CREATE INDEX IF NOT EXISTS idx_queue_channel_state_priority_arrival
  ON queue_items(channel_id, state, priority_tier, arrival_seq);
