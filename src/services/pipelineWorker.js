/**
 * Pipeline Worker — orchestrates the full message processing pipeline:
 *
 *   QUEUED → lock → PROCESSING → brain → GENERATED → safety → MODERATED
 *   → dispatch → POSTED → TTS enqueue → SPEAKING → ... → COMPLETED
 *
 * Enforces:
 *   - Only one active job per channel (single-response lock)
 *   - Paid messages processed before normal (via queue ordering)
 *   - Safety retry: regenerate once with stricter prompt, else FAILED_SAFE
 *   - Max 2 total attempts before FAILED_FINAL
 */

const { config } = require("../config");
const {
  getNextQueueItem,
  lockQueueItem,
  transitionToGenerated,
  transitionToModerated,
  transitionToPosted,
  transitionToSpeaking,
  finishSpeaking,
  failQueueItem,
  failSafety,
  getActiveItem,
} = require("./queueService");
const { generate } = require("./brainService");
const { check } = require("./safetyService");
const { dispatch } = require("./dispatchService");
const { recordEvent } = require("./eventLogService");

let broadcast = null; // Set by websocketBroadcaster when available

function setBroadcaster(fn) {
  broadcast = fn;
}

function emit(eventType, data) {
  if (broadcast) {
    broadcast({ type: eventType, ...data, timestamp: new Date().toISOString() });
  }
}

// Viewer conversation memory (shared with autoResponder)
const viewerMemory = new Map();

function viewerKey(channelId, username) {
  return `${String(channelId || "").toLowerCase()}::${String(username || "").toLowerCase()}`;
}

function getConversationHistory(queueItem) {
  const key = viewerKey(queueItem?.channel_id, queueItem?.username);
  const entry = viewerMemory.get(key);
  if (!entry) return [];
  // Prune stale
  const ttlMs = (config.autoResponder?.memoryTtlMinutes || 45) * 60 * 1000;
  if (Date.now() - entry.updatedAt > ttlMs) {
    viewerMemory.delete(key);
    return [];
  }
  return [...entry.turns];
}

function rememberTurn(channelId, username, role, text) {
  const key = viewerKey(channelId, username);
  const existing = viewerMemory.get(key) || { turns: [], updatedAt: 0 };
  existing.turns.push({ role, text: String(text || "").slice(0, 240) });
  const maxTurns = (config.autoResponder?.memorySize || 3) * 2;
  if (existing.turns.length > maxTurns) {
    existing.turns = existing.turns.slice(-maxTurns);
  }
  existing.updatedAt = Date.now();
  viewerMemory.set(key, existing);
}

/**
 * Process one queue item through the full pipeline.
 * Returns true if an item was processed, false if queue was empty.
 */
async function processOne(channelId) {
  // Enforce single-active-job lock
  const active = await getActiveItem(channelId);
  if (active) {
    return false;
  }

  const nextItem = await getNextQueueItem(channelId);
  if (!nextItem) {
    return false;
  }

  const workerId = config.autoResponder?.workerId || "pipeline-worker";
  const locked = await lockQueueItem(nextItem.id, workerId);
  if (!locked) {
    return false;
  }

  const queueItem = { ...nextItem, ...locked };
  const channelIdResolved = queueItem.channel_id || channelId;

  emit("pipeline_state", { channelId: channelIdResolved, state: "thinking", queueItemId: queueItem.id, username: queueItem.username });

  try {
    // ── Step 1: Generate response ──────────────────────────────────
    rememberTurn(channelIdResolved, queueItem.username, "viewer", queueItem.message_text);

    const conversationHistory = getConversationHistory(queueItem);
    let generated;
    try {
      generated = await generate({ queueItem, conversationHistory });
    } catch (err) {
      await failQueueItem(queueItem.id, `brain_error: ${err.message}`);
      emit("pipeline_state", { channelId: channelIdResolved, state: "failed", queueItemId: queueItem.id, error: err.message });
      return true;
    }

    await transitionToGenerated(queueItem.id);

    // ── Step 2: Safety check ───────────────────────────────────────
    let safetyResult = await check({
      responseText: generated.text,
      channelId: channelIdResolved,
      username: queueItem.username,
    });

    if (!safetyResult.allowed) {
      // Regenerate once with stricter prompt
      try {
        generated = await generate({ queueItem, conversationHistory, strict: true });
        safetyResult = await check({
          responseText: generated.text,
          channelId: channelIdResolved,
          username: queueItem.username,
        });
      } catch {
        // Strict generation also failed
      }

      if (!safetyResult.allowed) {
        await failSafety(queueItem.id, safetyResult.reasons.join("; "));
        emit("pipeline_state", { channelId: channelIdResolved, state: "failed", queueItemId: queueItem.id, error: "safety_rejected" });
        return true;
      }
    }

    await transitionToModerated(queueItem.id);

    // ── Step 3: Dispatch to Twitch ─────────────────────────────────
    try {
      await dispatch({
        channelId: channelIdResolved,
        username: queueItem.username,
        queueItemId: queueItem.id,
        finalOutput: generated.text,
        promptSnapshot: generated.promptSnapshot,
        rawOutput: generated.rawOutput,
        safetyStatus: safetyResult.riskLevel === "LOW" ? "ALLOW" : "REVIEW",
        safetyReason: safetyResult.reasons[0] || null,
      });
    } catch (err) {
      await failQueueItem(queueItem.id, `dispatch_error: ${err.message}`);
      emit("pipeline_state", { channelId: channelIdResolved, state: "failed", queueItemId: queueItem.id, error: err.message });
      return true;
    }

    await transitionToPosted(queueItem.id);

    // ── Step 4: Enqueue TTS ────────────────────────────────────────
    const ttsService = require("./ttsService");
    await ttsService.enqueue({
      queueItemId: queueItem.id,
      text: generated.text,
      channelId: channelIdResolved,
    });

    await transitionToSpeaking(queueItem.id);
    emit("pipeline_state", { channelId: channelIdResolved, state: "speaking", queueItemId: queueItem.id, text: generated.text });

    // TTS completion callback will call finishSpeaking and emit idle
    rememberTurn(channelIdResolved, queueItem.username, "sam", generated.text);

    await recordEvent({
      channelId: channelIdResolved,
      component: "pipeline-worker",
      eventType: "PIPELINE_COMPLETE",
      severity: "INFO",
      messageId: queueItem.message_id,
      queueItemId: queueItem.id,
      context: { workerId },
    });

    return true;
  } catch (error) {
    await failQueueItem(queueItem.id, error.message).catch(() => {});
    emit("pipeline_state", { channelId: channelIdResolved, state: "failed", queueItemId: queueItem.id, error: error.message });

    await recordEvent({
      channelId: channelIdResolved,
      component: "pipeline-worker",
      eventType: "PIPELINE_ERROR",
      severity: "ERROR",
      messageId: queueItem.message_id,
      queueItemId: queueItem.id,
      context: { error: error.message, workerId },
    }).catch(() => {});

    return true;
  }
}

// ── Polling loop ────────────────────────────────────────────────────

const pipelineState = {
  running: false,
  timer: null,
};

function start(getChannelId) {
  if (pipelineState.running) return;
  pipelineState.running = true;

  const pollMs = config.autoResponder?.pollMs || 1200;

  pipelineState.timer = setInterval(() => {
    const channelId = getChannelId();
    if (!channelId) return;
    processOne(channelId).catch((err) => {
      console.error("[pipeline-worker] poll error:", err.message);
    });
  }, pollMs);

  // Run immediately on start
  const channelId = getChannelId();
  if (channelId) {
    processOne(channelId).catch(() => {});
  }
}

function stop() {
  if (pipelineState.timer) {
    clearInterval(pipelineState.timer);
    pipelineState.timer = null;
  }
  pipelineState.running = false;
}

function isRunning() {
  return pipelineState.running;
}

module.exports = {
  processOne,
  start,
  stop,
  isRunning,
  setBroadcaster,
};
