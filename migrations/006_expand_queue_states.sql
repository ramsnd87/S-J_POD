-- Migration 006: Expand queue_items state machine
-- States: QUEUED → PROCESSING → GENERATED → MODERATED → POSTED → SPEAKING → COMPLETED
-- Failure states: FAILED (retryable) → re-queued, FAILED_FINAL (terminal)
-- FAILED_SAFE: safety gate rejected, terminal

-- Add new columns for granular pipeline tracking
ALTER TABLE queue_items
  ADD COLUMN IF NOT EXISTS generated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS posted_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS speaking_at  TIMESTAMPTZ;

-- Update the state check constraint to accept all pipeline states
-- (PostgreSQL doesn't have ENUMs by default, so we use a CHECK constraint)
-- Drop old constraint if exists, then add new one
DO $$
BEGIN
  ALTER TABLE queue_items DROP CONSTRAINT IF EXISTS queue_items_state_check;
  ALTER TABLE queue_items ADD CONSTRAINT queue_items_state_check
    CHECK (state IN (
      'QUEUED',
      'PROCESSING',
      'GENERATED',
      'MODERATED',
      'POSTED',
      'SPEAKING',
      'COMPLETED',
      'FAILED',
      'FAILED_FINAL',
      'FAILED_SAFE'
    ));
EXCEPTION WHEN others THEN
  -- Constraint may not exist on fresh DBs, that's fine
  NULL;
END $$;

-- Index for the expanded state machine queries
CREATE INDEX IF NOT EXISTS idx_queue_items_state_pipeline
  ON queue_items (channel_id, state, priority_tier, arrival_seq);
