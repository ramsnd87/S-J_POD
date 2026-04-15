const { query } = require("../db");

const ALLOWED_SEVERITIES = new Set(["INFO", "WARN", "ERROR"]);

function normalizeSeverity(rawSeverity) {
  const severity = String(rawSeverity || "INFO").toUpperCase();
  if (!ALLOWED_SEVERITIES.has(severity)) {
    return "INFO";
  }
  return severity;
}

function normalizeLimit(rawLimit, fallback = 25) {
  const parsed = Number(rawLimit);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(Math.floor(parsed), 1), 200);
}

async function recordEvent(event, client) {
  const runner = client && typeof client.query === "function" ? client : { query };

  const payload = {
    channelId: event?.channelId || null,
    component: event?.component || "sam-backend",
    eventType: event?.eventType || "UNKNOWN_EVENT",
    severity: normalizeSeverity(event?.severity),
    messageId: event?.messageId || null,
    queueItemId: event?.queueItemId || null,
    context: event?.context || null,
  };

  try {
    const result = await runner.query(
      `
      INSERT INTO event_logs (
        channel_id,
        component,
        event_type,
        severity,
        message_id,
        queue_item_id,
        context_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, channel_id, component, event_type, severity, message_id, queue_item_id, context_json, created_at
      `,
      [
        payload.channelId,
        payload.component,
        payload.eventType,
        payload.severity,
        payload.messageId,
        payload.queueItemId,
        payload.context,
      ]
    );

    return result.rows[0] || null;
  } catch (error) {
    console.error(`[event-log] insert_failed: ${error.message}`);
    return null;
  }
}

async function getRecentEventLogs(channelId, limit = 25) {
  const safeLimit = normalizeLimit(limit, 25);

  const result = await query(
    `
    SELECT
      id,
      channel_id,
      component,
      event_type,
      severity,
      message_id,
      queue_item_id,
      context_json,
      created_at
    FROM event_logs
    WHERE ($1::text IS NULL OR channel_id = $1)
    ORDER BY created_at DESC
    LIMIT $2
    `,
    [channelId || null, safeLimit]
  );

  return result.rows;
}

module.exports = {
  recordEvent,
  getRecentEventLogs,
};
