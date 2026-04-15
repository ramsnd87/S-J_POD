const express = require("express");
const { query } = require("../db");
const { assertRequiredFields } = require("../utils/validation");
const { getRecord, resetUser, resetAll: resetAllViolations } = require("../utils/userViolationTracker");
const {
  ingestTwitchEvent,
  getNextQueueItem,
  lockQueueItem,
  completeQueueItem,
  failQueueItem,
} = require("../services/queueService");
const { getRecentEventLogs } = require("../services/eventLogService");
const {
  collaborationRoomService,
  DEFAULT_ROOM_ID,
} = require("../services/collaborationRoomService");
const { generateConsultationReply } = require("../services/consultationService");
const { productivityService } = require("../services/productivityService");
const {
  listTopics,
  getTopic,
  addTopic,
  updateTopic,
  deleteTopic,
} = require("../services/knowledgeBaseService");
const knowledgeBase = require("../services/knowledgeBaseService");
const { generateDirectReply } = require("../services/autoResponderService");

const router = express.Router();

function parseLimit(rawLimit, fallback, max) {
  const parsed = Number(rawLimit);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(Math.floor(parsed), 1), max);
}

router.post("/events/twitch", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, [
      "source_event_id",
      "channel_id",
      "user_id",
      "username",
      "message_text",
    ]);

    const result = await ingestTwitchEvent(req.body);
    res.status(201).json({
      ok: true,
      message: result.message,
      queueItem: result.queueItem,
      moderation: result.moderation,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/collab/rooms", async (_req, res, next) => {
  try {
    const rooms = await collaborationRoomService.listRooms();
    res.json({ ok: true, rooms, defaultRoomId: DEFAULT_ROOM_ID });
  } catch (error) {
    next(error);
  }
});

router.get("/collab/rooms/:roomId", async (req, res, next) => {
  try {
    const room = await collaborationRoomService.getRoom(req.params.roomId);
    res.json({ ok: true, room });
  } catch (error) {
    next(error);
  }
});

router.get("/collab/rooms/:roomId/health", async (req, res, next) => {
  try {
    const health = await collaborationRoomService.getRoomHealth(req.params.roomId);
    res.json({ ok: true, health });
  } catch (error) {
    next(error);
  }
});

router.get("/collab/rooms/:roomId/command-center", async (req, res, next) => {
  try {
    const commandCenter = await collaborationRoomService.getCommandCenter(req.params.roomId);
    res.json({ ok: true, commandCenter });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/agents", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["name"]);
    const agent = await collaborationRoomService.upsertAgent(req.params.roomId, req.body);
    res.status(201).json({ ok: true, agent });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/agents/:agentId/runtime", async (req, res, next) => {
  try {
    const agent = await collaborationRoomService.updateAgentRuntime(
      req.params.roomId,
      req.params.agentId,
      req.body || {}
    );
    res.json({ ok: true, agent });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/agents/:agentId/heartbeat", async (req, res, next) => {
  try {
    const agent = await collaborationRoomService.recordHeartbeat(
      req.params.roomId,
      req.params.agentId,
      req.body || {}
    );
    res.json({ ok: true, agent });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/messages", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["authorName", "body"]);
    const message = await collaborationRoomService.addMessage(req.params.roomId, req.body);
    res.status(201).json({ ok: true, message });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/tasks", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["title"]);
    const task = await collaborationRoomService.addTask(req.params.roomId, req.body);
    res.status(201).json({ ok: true, task });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/tasks/:taskId", async (req, res, next) => {
  try {
    const task = await collaborationRoomService.updateTask(req.params.roomId, req.params.taskId, req.body);
    res.json({ ok: true, task });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/decisions", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["authorName", "summary"]);
    const decision = await collaborationRoomService.addDecision(req.params.roomId, req.body);
    res.status(201).json({ ok: true, decision });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/dispatch", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["authorName", "body"]);
    const result = await collaborationRoomService.dispatchRequest(req.params.roomId, req.body);
    res.status(201).json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/approvals", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["agentName", "title"]);
    const approval = await collaborationRoomService.requestApproval(req.params.roomId, req.body);
    res.status(201).json({ ok: true, approval });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/conversations", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["fromAgentId", "fromAgentName", "toAgentId", "toAgentName", "body"]);
    const conversation = await collaborationRoomService.sendAgentMessage(req.params.roomId, req.body);
    res.status(201).json({ ok: true, conversation });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/approvals/:approvalId", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["status"]);
    const approval = await collaborationRoomService.resolveApproval(
      req.params.roomId,
      req.params.approvalId,
      req.body
    );
    res.json({ ok: true, approval });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/learning", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["summary"]);
    const learningItem = await collaborationRoomService.addLearningItem(req.params.roomId, req.body);
    res.status(201).json({ ok: true, learningItem });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/learning/:learningId/review", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["reviewStatus"]);
    const learningItem = await collaborationRoomService.reviewLearningItem(
      req.params.roomId,
      req.params.learningId,
      req.body
    );
    res.json({ ok: true, learningItem });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/stream/start", async (req, res, next) => {
  try {
    const session = await collaborationRoomService.startStream(req.params.roomId);
    res.status(201).json({ ok: true, session });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/stream/end", async (req, res, next) => {
  try {
    const result = await collaborationRoomService.endStream(req.params.roomId);
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/collab/rooms/:roomId/permissions", async (req, res, next) => {
  try {
    const permissionPolicy = await collaborationRoomService.updatePermissionPolicy(
      req.params.roomId,
      req.body || {}
    );
    res.json({ ok: true, permissionPolicy });
  } catch (error) {
    next(error);
  }
});

router.get("/events/logs", async (req, res, next) => {
  try {
    const parsedLimit = parseLimit(req.query.limit, 25, 200);
    const channelId = req.query.channelId ? String(req.query.channelId) : null;
    const events = await getRecentEventLogs(channelId, parsedLimit);

    res.json({
      ok: true,
      channelId,
      events,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/productivity", async (_req, res, next) => {
  try {
    const workspace = await productivityService.getWorkspace();
    res.json({ ok: true, ...workspace });
  } catch (error) {
    next(error);
  }
});

router.post("/productivity/connect", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["provider", "accessToken"]);
    const state = await productivityService.connect(req.body);
    res.status(201).json({ ok: true, state });
  } catch (error) {
    next(error);
  }
});

router.post("/productivity/disconnect", async (_req, res, next) => {
  try {
    const state = await productivityService.disconnect();
    res.json({ ok: true, state });
  } catch (error) {
    next(error);
  }
});

router.post("/productivity/sync", async (_req, res, next) => {
  try {
    const workspace = await productivityService.syncWorkspace();
    res.json({ ok: true, ...workspace });
  } catch (error) {
    next(error);
  }
});

router.post("/productivity/meetings", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["title", "start", "end"]);
    const result = await productivityService.createMeeting(req.body);
    res.status(201).json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

// ─── Knowledge Base ──────────────────────────────────────────────────

router.get("/knowledge/topics", async (req, res, next) => {
  try {
    const filters = {};
    if (req.query.category) filters.category = req.query.category;
    if (req.query.enabled !== undefined) filters.enabled = req.query.enabled === "true";
    const result = await listTopics(filters);
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.get("/knowledge/topics/:topicId", async (req, res, next) => {
  try {
    const topic = await getTopic(req.params.topicId);
    if (!topic) {
      return res.status(404).json({ ok: false, error: "Topic not found" });
    }
    res.json({ ok: true, topic });
  } catch (error) {
    next(error);
  }
});

router.post("/knowledge/topics", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["title", "content"]);
    const topic = await addTopic(req.body);
    res.status(201).json({ ok: true, topic });
  } catch (error) {
    next(error);
  }
});

router.put("/knowledge/topics/:topicId", async (req, res, next) => {
  try {
    const topic = await updateTopic(req.params.topicId, req.body);
    res.json({ ok: true, topic });
  } catch (error) {
    next(error);
  }
});

router.delete("/knowledge/topics/:topicId", async (req, res, next) => {
  try {
    const result = await deleteTopic(req.params.topicId);
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

// ─── Direct Chat (Operator ↔ SAM 1-on-1) ────────────────────────────

router.post("/sam/chat", async (req, res, next) => {
  try {
    const messageText = String(req.body.message || "").trim();
    if (!messageText) {
      return res.status(400).json({ ok: false, error: "message is required" });
    }

    // Get training conversation history
    const history = await knowledgeBase.getTrainingHistory();

    // Record the operator's message
    await knowledgeBase.addTrainingTurn("operator", messageText);

    // Generate SAM's reply
    const result = await generateDirectReply(messageText, history);

    // Record SAM's reply
    await knowledgeBase.addTrainingTurn("sam", result.text);

    const updatedHistory = await knowledgeBase.getTrainingHistory();
    res.json({
      ok: true,
      reply: result.text,
      source: result.source,
      conversationLength: updatedHistory.length,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/sam/chat/history", async (_req, res, next) => {
  try {
    const history = await knowledgeBase.getTrainingHistory();
    res.json({ ok: true, history });
  } catch (error) {
    next(error);
  }
});

router.post("/sam/chat/clear", async (_req, res, next) => {
  try {
    await knowledgeBase.clearTrainingHistory();
    res.json({ ok: true, cleared: true });
  } catch (error) {
    next(error);
  }
});

// ─── SAM consults Claude ─────────────────────────────────────────────

/* ── Moderation violation tracker ─────────────────────────────────────────── */

router.get("/moderation/violations/:username", (req, res) => {
  const record = getRecord(req.params.username);
  res.json({ ok: true, username: req.params.username, record });
});

router.delete("/moderation/violations/:username", (req, res) => {
  resetUser(req.params.username);
  res.json({ ok: true, username: req.params.username, pardoned: true });
});

router.delete("/moderation/violations", (_req, res) => {
  resetAllViolations();
  res.json({ ok: true, reset: true });
});

router.post("/sam/consult", async (req, res, next) => {
  try {
    const question = String(req.body.question || "").trim();
    const context = String(req.body.context || "").trim();
    if (!question) {
      return res.status(400).json({ ok: false, error: "question is required" });
    }
    const result = await generateConsultationReply(question, context);
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.get("/queue/next", async (req, res, next) => {
  try {
    const { channelId } = req.query;
    if (!channelId) {
      return res.status(400).json({ ok: false, error: "channelId is required" });
    }

    const item = await getNextQueueItem(channelId);
    res.json({ ok: true, item });
  } catch (error) {
    next(error);
  }
});

router.post("/queue/:id/lock", async (req, res, next) => {
  try {
    const workerId = req.body.workerId || "worker-default";
    const item = await lockQueueItem(req.params.id, workerId);
    if (!item) {
      return res.status(409).json({ ok: false, error: "Unable to lock queue item" });
    }
    res.json({ ok: true, item });
  } catch (error) {
    next(error);
  }
});

router.post("/queue/:id/complete", async (req, res, next) => {
  try {
    const item = await completeQueueItem(req.params.id);
    if (!item) {
      return res.status(409).json({ ok: false, error: "Unable to complete queue item" });
    }
    res.json({ ok: true, item });
  } catch (error) {
    next(error);
  }
});

router.post("/queue/:id/fail", async (req, res, next) => {
  try {
    const item = await failQueueItem(req.params.id, req.body.reason);
    if (!item) {
      return res.status(404).json({ ok: false, error: "Queue item not found" });
    }
    res.json({ ok: true, item });
  } catch (error) {
    next(error);
  }
});

// ─── SAM Twitch Replies (for desktop TTS playback) ───────────────────
// Returns auto-responder replies sent to Twitch chat after a given timestamp.
// The desktop polls this to know when SAM spoke on stream so it can play TTS.
router.get("/sam/twitch-replies", async (req, res, next) => {
  try {
    const since = req.query.since ? new Date(req.query.since) : new Date(Date.now() - 30000);
    const result = await query(
      `SELECT r.id, r.final_output, r.posted_at,
              m.username, m.message_text
       FROM responses r
       JOIN queue_items qi ON qi.id = r.queue_item_id
       JOIN messages m ON m.id = qi.message_id
       WHERE r.posted_to_twitch = true
         AND r.posted_at > $1
       ORDER BY r.posted_at ASC
       LIMIT 20`,
      [since.toISOString()]
    );
    res.json({ ok: true, replies: result.rows });
  } catch (error) {
    next(error);
  }
});

// ── Twitch bot credentials (read-only, localhost-only use) ─────────────────────
router.get('/twitch/bot-credentials', (_req, res) => {
  const raw = process.env.TWITCH_BOT_OAUTH_TOKEN || '';
  const token = raw.replace(/^oauth:/i, '').trim();
  const clientId = (process.env.TWITCH_CLIENT_ID || '').trim();
  if (!token) {
    return res.status(404).json({ ok: false, error: 'TWITCH_BOT_OAUTH_TOKEN not set in .env' });
  }
  res.json({ ok: true, token, clientId });
});

module.exports = router;
