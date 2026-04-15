/**
 * In-memory database adapter.
 * Drop-in replacement for the pg-based db/index.js when PostgreSQL is unavailable.
 * Stores messages, queue_items, responses, and event_logs in plain arrays.
 * Supports the exact SQL patterns used throughout the SAM backend.
 */

let nextId = { messages: 1, queue_items: 1, responses: 1, event_logs: 1, tts_jobs: 1, settings_revisions: 1, user_assignments: 1, system_errors: 1 };
let arrivalSeq = 1;

const tables = {
  messages: [],
  queue_items: [],
  responses: [],
  event_logs: [],
  tts_jobs: [],
  settings_revisions: [],
  user_assignments: [],
  system_errors: [],
};

// ── SQL pattern matchers ────────────────────────────────────────────

function parseInsertMessages(params) {
  const row = {
    id: nextId.messages++,
    source_event_id: params[0],
    channel_id: params[1],
    user_id: params[2],
    username: params[3],
    message_text: params[4],
    message_type: params[5],
    amount_cents: params[6],
    moderation_status: params[7],
    moderation_reason: params[8],
    created_at: params[9] || new Date().toISOString(),
  };
  tables.messages.push(row);
  return {
    rows: [row],
    rowCount: 1,
  };
}

function parseInsertQueueItems(params) {
  const row = {
    id: nextId.queue_items++,
    message_id: params[0],
    channel_id: params[1],
    priority_tier: params[2],
    state: "QUEUED",
    arrival_seq: arrivalSeq++,
    attempt_count: 0,
    locked_by: null,
    locked_at: null,
    started_at: null,
    completed_at: null,
    last_error_text: null,
    generated_at: null,
    moderated_at: null,
    posted_at: null,
    speaking_at: null,
  };
  tables.queue_items.push(row);
  return {
    rows: [row],
    rowCount: 1,
  };
}

function parseInsertResponses(params) {
  const row = {
    id: nextId.responses++,
    queue_item_id: params[0],
    prompt_snapshot: params[1],
    raw_output: params[2],
    final_output: params[3],
    safety_status: params[4],
    safety_reason: params[5],
    posted_to_twitch: params[6],
    posted_at: params[6] ? new Date().toISOString() : null,
  };
  tables.responses.push(row);
  return { rows: [row], rowCount: 1 };
}

function parseInsertEventLogs(params) {
  const row = {
    id: nextId.event_logs++,
    channel_id: params[0],
    component: params[1],
    event_type: params[2],
    severity: params[3],
    message_id: params[4],
    queue_item_id: params[5],
    context_json: params[6],
    created_at: new Date().toISOString(),
  };
  tables.event_logs.push(row);
  return { rows: [row], rowCount: 1 };
}

function selectNextQueueItem(params) {
  const channelId = params[0];
  const items = tables.queue_items
    .filter((q) => q.channel_id === channelId && q.state === "QUEUED")
    .sort((a, b) => a.priority_tier - b.priority_tier || a.arrival_seq - b.arrival_seq);

  if (items.length === 0) {
    return { rows: [], rowCount: 0 };
  }

  const q = items[0];
  const m = tables.messages.find((msg) => msg.id === q.message_id) || {};
  return {
    rows: [{
      ...q,
      username: m.username,
      message_text: m.message_text,
      message_type: m.message_type,
      moderation_status: m.moderation_status,
      moderation_reason: m.moderation_reason,
      created_at: m.created_at,
    }],
    rowCount: 1,
  };
}

function updateQueueItemLock(params) {
  const [id, workerId] = params;
  const item = tables.queue_items.find((q) => q.id === id && q.state === "QUEUED");
  if (!item) return { rows: [], rowCount: 0 };

  item.state = "PROCESSING";
  item.locked_by = workerId;
  item.locked_at = new Date().toISOString();
  item.started_at = item.started_at || item.locked_at;
  return { rows: [item], rowCount: 1 };
}

function updateQueueItemComplete(params) {
  const [id] = params;
  const item = tables.queue_items.find((q) => q.id === id && ["PROCESSING", "SPEAKING", "POSTED", "MODERATED", "GENERATED"].includes(q.state));
  if (!item) return { rows: [], rowCount: 0 };

  item.state = "COMPLETED";
  item.completed_at = new Date().toISOString();
  item.locked_by = null;
  item.locked_at = null;
  return { rows: [item], rowCount: 1 };
}

function updateQueueItemGenerated(params) {
  const [id] = params;
  const item = tables.queue_items.find((q) => q.id === id && q.state === "PROCESSING");
  if (!item) return { rows: [], rowCount: 0 };
  item.state = "GENERATED";
  item.generated_at = new Date().toISOString();
  return { rows: [item], rowCount: 1 };
}

function updateQueueItemModerated(params) {
  const [id] = params;
  const item = tables.queue_items.find((q) => q.id === id && q.state === "GENERATED");
  if (!item) return { rows: [], rowCount: 0 };
  item.state = "MODERATED";
  item.moderated_at = new Date().toISOString();
  return { rows: [item], rowCount: 1 };
}

function updateQueueItemPosted(params) {
  const [id] = params;
  const item = tables.queue_items.find((q) => q.id === id && q.state === "MODERATED");
  if (!item) return { rows: [], rowCount: 0 };
  item.state = "POSTED";
  item.posted_at = new Date().toISOString();
  return { rows: [item], rowCount: 1 };
}

function updateQueueItemSpeaking(params) {
  const [id] = params;
  const item = tables.queue_items.find((q) => q.id === id && q.state === "POSTED");
  if (!item) return { rows: [], rowCount: 0 };
  item.state = "SPEAKING";
  item.speaking_at = new Date().toISOString();
  return { rows: [item], rowCount: 1 };
}

function updateQueueItemFailedSafe(params) {
  const [id, reason] = params;
  const item = tables.queue_items.find((q) => q.id === id);
  if (!item) return { rows: [], rowCount: 0 };
  item.state = "FAILED_SAFE";
  item.last_error_text = reason;
  item.locked_by = null;
  item.locked_at = null;
  return { rows: [item], rowCount: 1 };
}

function selectActiveItem(params) {
  const [channelId] = params;
  const active = tables.queue_items.find(
    (q) => q.channel_id === channelId && ["PROCESSING", "GENERATED", "MODERATED", "POSTED", "SPEAKING"].includes(q.state)
  );
  if (!active) return { rows: [], rowCount: 0 };
  return { rows: [active], rowCount: 1 };
}

function parseInsertTtsJobs(params) {
  const row = {
    id: nextId.tts_jobs++,
    queue_item_id: params[0],
    text: params[1],
    voice_profile: params[2] || "default",
    state: "QUEUED",
    started_at: null,
    ended_at: null,
    error_text: null,
    created_at: new Date().toISOString(),
  };
  tables.tts_jobs.push(row);
  return { rows: [row], rowCount: 1 };
}

function selectNextTtsJob(_params) {
  const job = tables.tts_jobs.find((j) => j.state === "QUEUED");
  if (!job) return { rows: [], rowCount: 0 };
  return { rows: [job], rowCount: 1 };
}

function updateTtsJobState(params) {
  const [id, state] = params;
  const job = tables.tts_jobs.find((j) => j.id === id);
  if (!job) return { rows: [], rowCount: 0 };
  job.state = state;
  if (state === "SPEAKING") job.started_at = new Date().toISOString();
  if (state === "COMPLETED" || state === "FAILED") job.ended_at = new Date().toISOString();
  if (params[2]) job.error_text = params[2];
  return { rows: [job], rowCount: 1 };
}

function parseInsertSettingsRevision(params) {
  const row = {
    id: nextId.settings_revisions++,
    revision_no: params[0],
    settings_json: params[1],
    changed_by: params[2] || "operator",
    created_at: new Date().toISOString(),
    is_active: params[3] !== undefined ? params[3] : true,
  };
  tables.settings_revisions.push(row);
  return { rows: [row], rowCount: 1 };
}

function parseInsertUserAssignment(params) {
  const row = {
    id: nextId.user_assignments++,
    channel_id: params[0],
    user_id: params[1],
    username: params[2],
    assignment_type: params[3],
    notes: params[4] || null,
    active: true,
    created_at: new Date().toISOString(),
  };
  tables.user_assignments.push(row);
  return { rows: [row], rowCount: 1 };
}

function parseInsertSystemError(params) {
  const row = {
    id: nextId.system_errors++,
    component: params[0],
    severity: params[1],
    error_code: params[2],
    error_text: params[3],
    context_json: params[4],
    created_at: new Date().toISOString(),
    resolved_at: null,
  };
  tables.system_errors.push(row);
  return { rows: [row], rowCount: 1 };
}

function selectQueueItemForUpdate(params) {
  const [id] = params;
  const item = tables.queue_items.find((q) => q.id === id);
  if (!item) return { rows: [], rowCount: 0 };
  return { rows: [item], rowCount: 1 };
}

function updateQueueItemState(params) {
  const [id, state, attemptCount, errorText] = params;
  const item = tables.queue_items.find((q) => q.id === id);
  if (!item) return { rows: [], rowCount: 0 };

  item.state = state;
  item.attempt_count = attemptCount;
  item.last_error_text = errorText;
  item.locked_by = null;
  item.locked_at = null;
  return { rows: [item], rowCount: 1 };
}

function selectDashboardItems(params) {
  const [channelId, limit] = params;
  const items = tables.queue_items
    .filter((q) => q.channel_id === channelId)
    .sort((a, b) => b.arrival_seq - a.arrival_seq)
    .slice(0, limit)
    .map((q) => {
      const m = tables.messages.find((msg) => msg.id === q.message_id) || {};
      return {
        ...q,
        username: m.username,
        message_text: m.message_text,
        message_type: m.message_type,
        moderation_status: m.moderation_status,
        moderation_reason: m.moderation_reason,
        created_at: m.created_at,
      };
    });
  return { rows: items, rowCount: items.length };
}

function selectDashboardCounts(params) {
  const [channelId] = params;
  const items = tables.queue_items.filter((q) => q.channel_id === channelId);
  return {
    rows: [{
      queued: String(items.filter((q) => q.state === "QUEUED").length),
      processing: String(items.filter((q) => ["PROCESSING", "GENERATED", "MODERATED", "POSTED", "SPEAKING"].includes(q.state)).length),
      completed: String(items.filter((q) => q.state === "COMPLETED").length),
      failed: String(items.filter((q) => q.state.startsWith("FAILED")).length),
    }],
    rowCount: 1,
  };
}

function selectModerationCounts(params) {
  const [channelId] = params;
  const msgs = tables.messages.filter((m) => m.channel_id === channelId);
  return {
    rows: [{
      allow_count: String(msgs.filter((m) => m.moderation_status === "ALLOW").length),
      review_count: String(msgs.filter((m) => m.moderation_status === "REVIEW").length),
      block_count: String(msgs.filter((m) => m.moderation_status === "BLOCK").length),
    }],
    rowCount: 1,
  };
}

function selectEventLogs(params) {
  const [channelId, limit] = params;
  const logs = tables.event_logs
    .filter((e) => e.channel_id === channelId)
    .sort((a, b) => b.id - a.id)
    .slice(0, limit);
  return { rows: logs, rowCount: logs.length };
}

function selectTwitchReplies(params) {
  const [sinceISO] = params;
  const since = new Date(sinceISO);
  const rows = tables.responses
    .filter((r) => r.posted_to_twitch && r.posted_at && new Date(r.posted_at) > since)
    .sort((a, b) => new Date(a.posted_at) - new Date(b.posted_at))
    .slice(0, 20)
    .map((r) => {
      const qi = tables.queue_items.find((q) => q.id === r.queue_item_id) || {};
      const m = tables.messages.find((msg) => msg.id === qi.message_id) || {};
      return {
        id: r.id,
        final_output: r.final_output,
        posted_at: r.posted_at,
        username: m.username || null,
        message_text: m.message_text || null,
      };
    });
  return { rows, rowCount: rows.length };
}

// ── Route SQL text to the right handler ─────────────────────────────

function routeQuery(text, params) {
  const sql = text.replace(/\s+/g, " ").trim().toLowerCase();

  // INSERT INTO messages
  if (sql.includes("insert into messages")) {
    return parseInsertMessages(params);
  }

  // INSERT INTO queue_items
  if (sql.includes("insert into queue_items")) {
    return parseInsertQueueItems(params);
  }

  // INSERT INTO responses
  if (sql.includes("insert into responses")) {
    return parseInsertResponses(params);
  }

  // INSERT INTO event_logs
  if (sql.includes("insert into event_logs")) {
    return parseInsertEventLogs(params);
  }

  // SELECT next queue item (JOIN with messages, state=QUEUED, ORDER BY priority/arrival)
  if (sql.includes("from queue_items") && sql.includes("join messages") && sql.includes("state = 'queued'") && sql.includes("limit")) {
    return selectNextQueueItem(params);
  }

  // UPDATE queue_items SET state = 'PROCESSING' (lock)
  if (sql.includes("update queue_items") && sql.includes("state = 'processing'") && sql.includes("locked_by")) {
    return updateQueueItemLock(params);
  }

  // UPDATE queue_items SET state = 'COMPLETED'
  if (sql.includes("update queue_items") && sql.includes("state = 'completed'")) {
    return updateQueueItemComplete(params);
  }

  // SELECT queue_items FOR UPDATE (used in failQueueItem transaction)
  if (sql.includes("from queue_items") && sql.includes("for update")) {
    return selectQueueItemForUpdate(params);
  }

  // UPDATE queue_items SET state = $2 (generic state update used in fail)
  if (sql.includes("update queue_items") && sql.includes("state = $2") && sql.includes("attempt_count")) {
    return updateQueueItemState(params);
  }

  // Dashboard: queue items with messages JOIN, ORDER BY arrival_seq DESC
  if (sql.includes("from queue_items") && sql.includes("join messages") && sql.includes("order by") && sql.includes("arrival_seq desc")) {
    return selectDashboardItems(params);
  }

  // Dashboard: queue counts with FILTER
  if (sql.includes("count(*)") && sql.includes("from queue_items") && sql.includes("filter")) {
    return selectDashboardCounts(params);
  }

  // Dashboard: moderation counts
  if (sql.includes("count(*)") && sql.includes("from messages") && sql.includes("filter")) {
    return selectModerationCounts(params);
  }

  // Event logs SELECT
  if (sql.includes("from event_logs") && sql.includes("order by")) {
    return selectEventLogs(params);
  }

  // Twitch replies SELECT (responses JOIN queue_items JOIN messages, used by desktop TTS poller)
  if (sql.includes("from responses") && sql.includes("join queue_items") && sql.includes("join messages")) {
    return selectTwitchReplies(params);
  }

  // Pipeline state transitions
  if (sql.includes("update queue_items") && sql.includes("state = 'generated'") && sql.includes("generated_at")) {
    return updateQueueItemGenerated(params);
  }
  if (sql.includes("update queue_items") && sql.includes("state = 'moderated'") && sql.includes("moderated_at")) {
    return updateQueueItemModerated(params);
  }
  if (sql.includes("update queue_items") && sql.includes("state = 'posted'") && sql.includes("posted_at")) {
    return updateQueueItemPosted(params);
  }
  if (sql.includes("update queue_items") && sql.includes("state = 'speaking'") && sql.includes("speaking_at")) {
    return updateQueueItemSpeaking(params);
  }
  if (sql.includes("update queue_items") && sql.includes("state = 'failed_safe'")) {
    return updateQueueItemFailedSafe(params);
  }

  // Active item check
  if (sql.includes("from queue_items") && sql.includes("state in") && sql.includes("'processing'") && sql.includes("'speaking'")) {
    return selectActiveItem(params);
  }

  // TTS jobs
  if (sql.includes("insert into tts_jobs")) {
    return parseInsertTtsJobs(params);
  }
  if (sql.includes("from tts_jobs") && sql.includes("state = 'queued'")) {
    return selectNextTtsJob(params);
  }
  if (sql.includes("update tts_jobs") && sql.includes("state =")) {
    return updateTtsJobState(params);
  }

  // Settings revisions
  if (sql.includes("insert into settings_revisions")) {
    return parseInsertSettingsRevision(params);
  }
  if (sql.includes("from settings_revisions") && sql.includes("is_active")) {
    const active = tables.settings_revisions.find((r) => r.is_active);
    return { rows: active ? [active] : [], rowCount: active ? 1 : 0 };
  }
  if (sql.includes("from settings_revisions") && sql.includes("order by")) {
    const sorted = [...tables.settings_revisions].sort((a, b) => b.revision_no - a.revision_no);
    const limit = params[0] || 50;
    return { rows: sorted.slice(0, limit), rowCount: sorted.length };
  }
  if (sql.includes("update settings_revisions") && sql.includes("is_active")) {
    const [id, isActive] = params;
    // Deactivate all, then activate target
    if (isActive) {
      tables.settings_revisions.forEach((r) => (r.is_active = false));
    }
    const rev = tables.settings_revisions.find((r) => r.id === id);
    if (rev) {
      rev.is_active = isActive;
      return { rows: [rev], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  // User assignments
  if (sql.includes("insert into user_assignments")) {
    return parseInsertUserAssignment(params);
  }
  if (sql.includes("from user_assignments")) {
    const channelId = params[0];
    const items = tables.user_assignments.filter((a) => a.channel_id === channelId && a.active);
    return { rows: items, rowCount: items.length };
  }
  if (sql.includes("update user_assignments")) {
    const [id] = params;
    const item = tables.user_assignments.find((a) => a.id === id);
    if (!item) return { rows: [], rowCount: 0 };
    if (params[1] !== undefined) item.assignment_type = params[1];
    if (params[2] !== undefined) item.notes = params[2];
    if (params[3] !== undefined) item.active = params[3];
    return { rows: [item], rowCount: 1 };
  }

  // System errors
  if (sql.includes("insert into system_errors")) {
    return parseInsertSystemError(params);
  }
  if (sql.includes("from system_errors") && sql.includes("order by")) {
    const limit = params[0] || 50;
    const sorted = [...tables.system_errors].sort((a, b) => b.id - a.id).slice(0, limit);
    return { rows: sorted, rowCount: sorted.length };
  }

  // Fallback: return empty result
  return { rows: [], rowCount: 0 };
}

// ── Public API (mirrors pg-based db/index.js) ───────────────────────

async function memQuery(text, params = []) {
  return routeQuery(text, params);
}

async function memWithTransaction(fn) {
  // In-memory: no real transactions needed, just execute
  const fakeClient = {
    query: (text, params = []) => routeQuery(text, params),
  };
  return fn(fakeClient);
}

module.exports = {
  pool: null,
  query: memQuery,
  withTransaction: memWithTransaction,
  isMemory: true,
};
