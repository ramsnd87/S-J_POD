/**
 * TTS Service — manages text-to-speech jobs with a speech lock.
 *
 * Only one TTS job plays at a time per channel. Jobs are queued FIFO
 * and processed in order. The service emits state events via the
 * WebSocket broadcaster so the UI can show speaking indicators.
 *
 * Actual speech synthesis happens on the client (desktop app / browser).
 * This service manages the *state* — the client polls or listens via WS
 * to know what to speak and when to start/stop.
 */

const { query } = require("../db");
const { finishSpeaking } = require("./queueService");
const { recordEvent } = require("./eventLogService");

let broadcast = null;

function setBroadcaster(fn) {
  broadcast = fn;
}

function emit(eventType, data) {
  if (broadcast) {
    broadcast({ type: eventType, ...data, timestamp: new Date().toISOString() });
  }
}

// In-memory speech lock state
const speechState = {
  currentJob: null, // { id, queueItemId, text, channelId, startedAt }
  speaking: false,
};

/**
 * Enqueue a TTS job for a completed response.
 */
async function enqueue({ queueItemId, text, voiceProfile, channelId }) {
  const result = await query(
    `
    INSERT INTO tts_jobs (
      queue_item_id, text, voice_profile, state
    ) VALUES ($1, $2, $3, 'QUEUED')
    RETURNING id, queue_item_id, text, voice_profile, state, created_at
    `,
    [queueItemId, text, voiceProfile || "default"]
  );

  const job = result.rows[0];

  emit("tts_enqueued", { jobId: job.id, queueItemId, channelId, text });

  // If nothing is currently speaking, start this job immediately
  if (!speechState.speaking) {
    await startSpeaking(job, channelId);
  }

  return job;
}

/**
 * Start speaking a TTS job.
 */
async function startSpeaking(job, channelId) {
  speechState.speaking = true;
  speechState.currentJob = {
    id: job.id,
    queueItemId: job.queue_item_id,
    text: job.text,
    channelId,
    startedAt: new Date().toISOString(),
  };

  await query(
    `UPDATE tts_jobs SET state = 'SPEAKING', started_at = NOW() WHERE id = $1`,
    [job.id]
  ).catch(() => {});

  emit("speech_state", {
    state: "speaking",
    jobId: job.id,
    queueItemId: job.queue_item_id,
    channelId,
    text: job.text,
  });
}

/**
 * Called by the client when speech playback finishes.
 * Advances the queue item to COMPLETED and checks for next TTS job.
 */
async function completeSpeaking(jobId) {
  const current = speechState.currentJob;

  if (current && (current.id === jobId || String(current.id) === String(jobId))) {
    // Mark TTS job completed
    await query(
      `UPDATE tts_jobs SET state = 'COMPLETED', ended_at = NOW() WHERE id = $1`,
      [jobId]
    ).catch(() => {});

    // Transition queue item from SPEAKING → COMPLETED
    if (current.queueItemId) {
      await finishSpeaking(current.queueItemId).catch(() => {});
    }

    const channelId = current.channelId;

    speechState.speaking = false;
    speechState.currentJob = null;

    emit("speech_state", { state: "idle", channelId });

    // Check for next queued TTS job
    const next = await query(
      `SELECT * FROM tts_jobs WHERE state = 'QUEUED' ORDER BY created_at ASC LIMIT 1`,
      []
    );

    if (next.rows.length > 0) {
      await startSpeaking(next.rows[0], channelId);
    }

    return { completed: true };
  }

  return { completed: false, error: "Job not currently speaking" };
}

/**
 * Called by the client if speech playback fails.
 */
async function failSpeaking(jobId, errorText) {
  const current = speechState.currentJob;

  if (current && (current.id === jobId || String(current.id) === String(jobId))) {
    await query(
      `UPDATE tts_jobs SET state = 'FAILED', ended_at = NOW(), error_text = $2 WHERE id = $1`,
      [jobId, errorText || "TTS playback failed"]
    ).catch(() => {});

    // Still complete the queue item so the pipeline moves on
    if (current.queueItemId) {
      await finishSpeaking(current.queueItemId).catch(() => {});
    }

    const channelId = current.channelId;

    speechState.speaking = false;
    speechState.currentJob = null;

    emit("speech_state", { state: "idle", channelId });

    await recordEvent({
      channelId,
      component: "tts-service",
      eventType: "TTS_FAILED",
      severity: "WARN",
      context: { jobId, error: errorText },
    }).catch(() => {});

    // Try next job
    const next = await query(
      `SELECT * FROM tts_jobs WHERE state = 'QUEUED' ORDER BY created_at ASC LIMIT 1`,
      []
    );
    if (next.rows.length > 0) {
      await startSpeaking(next.rows[0], channelId);
    }

    return { failed: true };
  }

  return { failed: false, error: "Job not currently speaking" };
}

/**
 * Get current speech state for the UI.
 */
function getCurrentState() {
  return {
    speaking: speechState.speaking,
    currentJob: speechState.currentJob,
  };
}

/**
 * Skip the current TTS job (operator action).
 */
async function skipCurrent() {
  if (!speechState.currentJob) {
    return { skipped: false };
  }
  return completeSpeaking(speechState.currentJob.id);
}

module.exports = {
  enqueue,
  completeSpeaking,
  failSpeaking,
  getCurrentState,
  skipCurrent,
  setBroadcaster,
};
