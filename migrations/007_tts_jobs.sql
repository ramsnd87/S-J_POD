-- Migration 007: Create tts_jobs table
-- Tracks text-to-speech jobs through the speech queue

CREATE TABLE IF NOT EXISTS tts_jobs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_item_id   UUID REFERENCES queue_items(id) ON DELETE SET NULL,
  text            TEXT NOT NULL,
  voice_profile   TEXT NOT NULL DEFAULT 'default',
  state           TEXT NOT NULL DEFAULT 'QUEUED'
                  CHECK (state IN ('QUEUED', 'SPEAKING', 'COMPLETED', 'FAILED')),
  started_at      TIMESTAMPTZ,
  ended_at        TIMESTAMPTZ,
  error_text      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tts_jobs_state_created
  ON tts_jobs (state, created_at);
