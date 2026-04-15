const { query, withTransaction } = require("../db");
const { config } = require("../config");
const { evaluateModeration } = require("../utils/moderationPolicy");
const { evaluateContent } = require("./contentFilterAgent");
const { recordEvent } = require("./eventLogService");
const { recordViolation } = require("../utils/userViolationTracker");

// Lazy-load twitchAdapter to avoid circular dependency
// (twitchAdapter → queueService → twitchAdapter)
function getTwitchAdapter() {
  return require("./twitchAdapter");
}

const PRIORITY_TIER = {
  PAID: 0,
  NORMAL: 1,
};

function normalizeMessageType(rawType) {
  const type = String(rawType || "NORMAL").toUpperCase();
  if (type === "PAID") return "PAID";
  return "NORMAL";
}

function buildModerationDecision(event) {
  return evaluateModeration({
    messageText: event.message_text,
    username: event.username,
    botUsername: config.twitch.botUsername,
    blockTerms: config.moderation.blockTerms,
    reviewTerms: config.moderation.reviewTerms,
    enabled: config.moderation.enabled,
  });
}

async function ingestTwitchEvent(event) {
  const messageType = normalizeMessageType(event.message_type);
  const priorityTier = PRIORITY_TIER[messageType];
  const moderationDecision = buildModerationDecision(event);
  const moderationReason = moderationDecision.reasons.length
    ? moderationDecision.reasons.join("; ")
    : null;

  return withTransaction(async (client) => {
    const messageInsert = await client.query(
      `
      INSERT INTO messages (
        source_event_id,
        channel_id,
        user_id,
        username,
        message_text,
        message_type,
        amount_cents,
        moderation_status,
        moderation_reason,
        created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10, NOW()))
      RETURNING id, channel_id, user_id, username, message_type, moderation_status, moderation_reason, created_at
      `,
      [
        event.source_event_id,
        event.channel_id,
        event.user_id,
        event.username,
        event.message_text,
        messageType,
        event.amount_cents,
        moderationDecision.status,
        moderationReason,
        event.created_at,
      ]
    );

    const message = messageInsert.rows[0];

    await recordEvent(
      {
        channelId: message.channel_id,
        component: "queue-service",
        eventType: "MESSAGE_INGESTED",
        severity: "INFO",
        messageId: message.id,
        context: {
          username: message.username,
          messageType,
          moderationStatus: moderationDecision.status,
        },
      },
      client
    );

    if (!moderationDecision.queueAllowed) {
      await recordEvent(
        {
          channelId: message.channel_id,
          component: "moderation",
          eventType: "MESSAGE_BLOCKED",
          severity: "WARN",
          messageId: message.id,
          context: {
            reasons: moderationDecision.reasons,
            safeFallbackReply: config.moderation.safeFallbackReply,
          },
        },
        client
      );

      // Don't count self-replies or spam floods toward TOS violations
      const isSpamOrSelf =
        moderationDecision.reasons.some(
          (r) => r.startsWith("spam:") || r === "self_reply_blocked"
        );

      if (!isSpamOrSelf && message.username) {
        const violationReason = moderationDecision.reasons[0] || "TOS violation";
        const { count, action } = recordViolation(message.username, violationReason);

        // Fire-and-forget — don't block the response on Twitch API latency
        const { warnUser, timeoutUser, banUser } = getTwitchAdapter();
        if (action === "warn") {
          warnUser(message.channel_id, message.username, violationReason).catch(() => {});
        } else if (action === "timeout") {
          timeoutUser(message.channel_id, message.username, violationReason).catch(() => {});
        } else {
          banUser(message.channel_id, message.username, violationReason).catch(() => {});
        }

        await recordEvent(
          {
            channelId: message.channel_id,
            component: "moderation",
            eventType: "VIOLATION_ACTION_TAKEN",
            severity: action === "ban" ? "ERROR" : "WARN",
            messageId: message.id,
            context: { username: message.username, violationCount: count, action, violationReason },
          },
          client
        );
      }

      return {
        message,
        queueItem: null,
        moderation: {
          status: moderationDecision.status,
          reasons: moderationDecision.reasons,
          safeFallbackReply: config.moderation.safeFallbackReply,
        },
      };
    }

    // ── AI Content Filter Agent ─────────────────────────────────────────
    // Regex passed — now run the AI classifier for subtle TOS violations.
    // This catches things regex misses: innuendo, coded language, prompt
    // injection disguised as normal text, etc.
    const filterResult = await evaluateContent({
      messageText: event.message_text,
      username: event.username,
      channelId: message.channel_id,
      messageId: message.id,
    });

    if (!filterResult.allowed) {
      await recordEvent(
        {
          channelId: message.channel_id,
          component: "content-filter-agent",
          eventType: "MESSAGE_BLOCKED",
          severity: "WARN",
          messageId: message.id,
          context: {
            reason: filterResult.reason,
            source: filterResult.source,
            safeFallbackReply: config.moderation.safeFallbackReply,
          },
        },
        client
      );

      // Count AI-flagged messages as TOS violations (rate-limit blocks don't count)
      if (filterResult.source === "ai_filter" && message.username) {
        const violationReason = "AI content filter: message flagged as unsafe";
        const { count, action } = recordViolation(message.username, violationReason);

        const { warnUser, timeoutUser, banUser } = getTwitchAdapter();
        if (action === "warn") {
          warnUser(message.channel_id, message.username, violationReason).catch(() => {});
        } else if (action === "timeout") {
          timeoutUser(message.channel_id, message.username, violationReason).catch(() => {});
        } else {
          banUser(message.channel_id, message.username, violationReason).catch(() => {});
        }
      }

      // Update the message row to reflect the AI block
      await client.query(
        `UPDATE messages SET moderation_status = 'BLOCK', moderation_reason = $2 WHERE id = $1`,
        [message.id, `content_filter:${filterResult.reason}`]
      );

      return {
        message,
        queueItem: null,
        moderation: {
          status: "BLOCK",
          reasons: [`content_filter:${filterResult.reason}`],
          safeFallbackReply: config.moderation.safeFallbackReply,
        },
      };
    }

    const queueInsert = await client.query(
      `
      INSERT INTO queue_items (
        message_id,
        channel_id,
        priority_tier,
        state
      ) VALUES ($1, $2, $3, 'QUEUED')
      RETURNING id, message_id, channel_id, priority_tier, arrival_seq, state
      `,
      [message.id, message.channel_id, priorityTier]
    );

    const queueItem = queueInsert.rows[0];

    await recordEvent(
      {
        channelId: queueItem.channel_id,
        component: "queue-service",
        eventType: "QUEUE_ITEM_ENQUEUED",
        severity: moderationDecision.status === "REVIEW" ? "WARN" : "INFO",
        messageId: queueItem.message_id,
        queueItemId: queueItem.id,
        context: {
          priorityTier: queueItem.priority_tier,
          moderationStatus: moderationDecision.status,
          moderationReasons: moderationDecision.reasons,
        },
      },
      client
    );

    return {
      message,
      queueItem,
      moderation: {
        status: moderationDecision.status,
        reasons: moderationDecision.reasons,
        safeFallbackReply: config.moderation.safeFallbackReply,
      },
    };
  });
}

async function getNextQueueItem(channelId) {
  const result = await query(
    `
    SELECT
      q.id,
      q.message_id,
      q.channel_id,
      q.priority_tier,
      q.arrival_seq,
      q.state,
      m.username,
      m.message_text,
      m.message_type,
      m.moderation_status,
      m.moderation_reason,
      m.created_at
    FROM queue_items q
    JOIN messages m ON m.id = q.message_id
    WHERE q.channel_id = $1
      AND q.state = 'QUEUED'
    ORDER BY q.priority_tier ASC, q.arrival_seq ASC
    LIMIT 1
    `,
    [channelId]
  );

  return result.rows[0] || null;
}

async function lockQueueItem(id, workerId) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'PROCESSING',
        locked_by = $2,
        locked_at = NOW(),
        started_at = COALESCE(started_at, NOW())
    WHERE id = $1
      AND state = 'QUEUED'
    RETURNING id, message_id, channel_id, state, locked_by, locked_at
    `,
    [id, workerId]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_LOCKED",
      severity: "INFO",
      messageId: item.message_id,
      queueItemId: item.id,
      context: { workerId: item.locked_by },
    });
  }

  return item;
}

async function completeQueueItem(id) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'COMPLETED',
        completed_at = NOW(),
        locked_by = NULL,
        locked_at = NULL
    WHERE id = $1
      AND state IN ('PROCESSING', 'SPEAKING', 'POSTED', 'MODERATED', 'GENERATED')
    RETURNING id, message_id, channel_id, state, completed_at
    `,
    [id]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_COMPLETED",
      severity: "INFO",
      messageId: item.message_id,
      queueItemId: item.id,
      context: { completedAt: item.completed_at },
    });
  }

  return item;
}

// ── Expanded pipeline state transitions ─────────────────────────────

async function transitionToGenerated(id) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'GENERATED',
        generated_at = NOW()
    WHERE id = $1
      AND state = 'PROCESSING'
    RETURNING id, message_id, channel_id, state, generated_at
    `,
    [id]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_GENERATED",
      severity: "INFO",
      messageId: item.message_id,
      queueItemId: item.id,
    });
  }
  return item;
}

async function transitionToModerated(id) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'MODERATED',
        moderated_at = NOW()
    WHERE id = $1
      AND state = 'GENERATED'
    RETURNING id, message_id, channel_id, state, moderated_at
    `,
    [id]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_MODERATED",
      severity: "INFO",
      messageId: item.message_id,
      queueItemId: item.id,
    });
  }
  return item;
}

async function transitionToPosted(id) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'POSTED',
        posted_at = NOW()
    WHERE id = $1
      AND state = 'MODERATED'
    RETURNING id, message_id, channel_id, state, posted_at
    `,
    [id]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_POSTED",
      severity: "INFO",
      messageId: item.message_id,
      queueItemId: item.id,
    });
  }
  return item;
}

async function transitionToSpeaking(id) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'SPEAKING',
        speaking_at = NOW()
    WHERE id = $1
      AND state = 'POSTED'
    RETURNING id, message_id, channel_id, state, speaking_at
    `,
    [id]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_SPEAKING",
      severity: "INFO",
      messageId: item.message_id,
      queueItemId: item.id,
    });
  }
  return item;
}

async function finishSpeaking(id) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'COMPLETED',
        completed_at = NOW(),
        locked_by = NULL,
        locked_at = NULL
    WHERE id = $1
      AND state = 'SPEAKING'
    RETURNING id, message_id, channel_id, state, completed_at
    `,
    [id]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_COMPLETED",
      severity: "INFO",
      messageId: item.message_id,
      queueItemId: item.id,
      context: { completedAt: item.completed_at },
    });
  }
  return item;
}

async function failSafety(id, reason) {
  const result = await query(
    `
    UPDATE queue_items
    SET state = 'FAILED_SAFE',
        last_error_text = $2,
        locked_by = NULL,
        locked_at = NULL
    WHERE id = $1
    RETURNING id, message_id, channel_id, state, last_error_text
    `,
    [id, reason || "Safety gate rejected"]
  );

  const item = result.rows[0] || null;
  if (item) {
    await recordEvent({
      channelId: item.channel_id,
      component: "queue-service",
      eventType: "QUEUE_ITEM_FAILED_SAFE",
      severity: "WARN",
      messageId: item.message_id,
      queueItemId: item.id,
      context: { reason },
    });
  }
  return item;
}

async function getActiveItem(channelId) {
  const result = await query(
    `
    SELECT q.id, q.message_id, q.channel_id, q.state, q.locked_by
    FROM queue_items q
    WHERE q.channel_id = $1
      AND q.state IN ('PROCESSING', 'GENERATED', 'MODERATED', 'POSTED', 'SPEAKING')
    LIMIT 1
    `,
    [channelId]
  );
  return result.rows[0] || null;
}

async function failQueueItem(id, reason) {
  return withTransaction(async (client) => {
    const currentRes = await client.query(
      `
      SELECT id, message_id, channel_id, attempt_count
      FROM queue_items
      WHERE id = $1
      FOR UPDATE
      `,
      [id]
    );

    if (currentRes.rows.length === 0) {
      return null;
    }

    const current = currentRes.rows[0];
    const nextAttempts = Number(current.attempt_count) + 1;
    const nextState = nextAttempts >= 2 ? "FAILED_FINAL" : "QUEUED";

    const updateRes = await client.query(
      `
      UPDATE queue_items
      SET state = $2,
          attempt_count = $3,
          last_error_text = $4,
          locked_by = NULL,
          locked_at = NULL
      WHERE id = $1
      RETURNING id, message_id, channel_id, state, attempt_count, last_error_text
      `,
      [id, nextState, nextAttempts, reason || "Unknown failure"]
    );

    const updated = updateRes.rows[0] || null;

    if (updated) {
      await recordEvent(
        {
          channelId: updated.channel_id,
          component: "queue-service",
          eventType: nextState === "FAILED_FINAL" ? "QUEUE_ITEM_FAILED_FINAL" : "QUEUE_ITEM_REQUEUED",
          severity: nextState === "FAILED_FINAL" ? "ERROR" : "WARN",
          messageId: updated.message_id,
          queueItemId: updated.id,
          context: {
            attemptCount: updated.attempt_count,
            lastError: updated.last_error_text,
          },
        },
        client
      );
    }

    return updated;
  });
}

async function getDashboard(channelId, limit) {
  const queueRes = await query(
    `
    SELECT
      q.id,
      q.message_id,
      q.priority_tier,
      q.arrival_seq,
      q.state,
      q.attempt_count,
      q.last_error_text,
      m.username,
      m.message_text,
      m.message_type,
      m.moderation_status,
      m.moderation_reason,
      m.created_at
    FROM queue_items q
    JOIN messages m ON m.id = q.message_id
    WHERE q.channel_id = $1
    ORDER BY q.arrival_seq DESC
    LIMIT $2
    `,
    [channelId, limit]
  );

  const countsRes = await query(
    `
    SELECT
      COUNT(*) FILTER (WHERE state = 'QUEUED') AS queued,
      COUNT(*) FILTER (WHERE state = 'PROCESSING') AS processing,
      COUNT(*) FILTER (WHERE state = 'COMPLETED') AS completed,
      COUNT(*) FILTER (WHERE state LIKE 'FAILED%') AS failed
    FROM queue_items
    WHERE channel_id = $1
    `,
    [channelId]
  );

  const moderationRes = await query(
    `
    SELECT
      COUNT(*) FILTER (WHERE moderation_status = 'ALLOW') AS allow_count,
      COUNT(*) FILTER (WHERE moderation_status = 'REVIEW') AS review_count,
      COUNT(*) FILTER (WHERE moderation_status = 'BLOCK') AS block_count
    FROM messages
    WHERE channel_id = $1
    `,
    [channelId]
  );

  return {
    summary: countsRes.rows[0],
    moderationSummary: moderationRes.rows[0],
    items: queueRes.rows,
  };
}

module.exports = {
  ingestTwitchEvent,
  getNextQueueItem,
  lockQueueItem,
  completeQueueItem,
  failQueueItem,
  getDashboard,
  transitionToGenerated,
  transitionToModerated,
  transitionToPosted,
  transitionToSpeaking,
  finishSpeaking,
  failSafety,
  getActiveItem,
};
