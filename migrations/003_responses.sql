CREATE TABLE IF NOT EXISTS responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_item_id UUID NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE,
  prompt_snapshot TEXT,
  raw_output TEXT,
  final_output TEXT,
  safety_status TEXT,
  safety_reason TEXT,
  posted_to_twitch BOOLEAN NOT NULL DEFAULT FALSE,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_responses_queue_item_id
  ON responses(queue_item_id);
