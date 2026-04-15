/**
 * Operator UI API routes — Phase 2-4 endpoints per the technical spec.
 *
 * Brain + Safety + Dispatch (Phase 2)
 * TTS (Phase 3)
 * Settings + Assignments + Errors + History (Phase 4)
 */

const express = require("express");
const { query } = require("../db");
const { assertRequiredFields } = require("../utils/validation");
const { generate } = require("../services/brainService");
const { check } = require("../services/safetyService");
const { dispatch } = require("../services/dispatchService");
const ttsService = require("../services/ttsService");
const settingsService = require("../services/settingsService");
const assignmentService = require("../services/assignmentService");

const router = express.Router();

// ─── Phase 2: Brain + Safety + Dispatch ──────────────────────────────

router.post("/brain/generate", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["username", "message_text"]);
    const result = await generate({
      queueItem: req.body,
      conversationHistory: req.body.conversationHistory || [],
      strict: req.body.strict || false,
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/safety/check", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["responseText"]);
    const result = await check({
      responseText: req.body.responseText,
      channelId: req.body.channelId,
      username: req.body.username,
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/dispatch/twitch", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["channelId", "finalOutput", "queueItemId"]);
    const result = await dispatch({
      channelId: req.body.channelId,
      username: req.body.username,
      queueItemId: req.body.queueItemId,
      finalOutput: req.body.finalOutput,
      promptSnapshot: req.body.promptSnapshot || null,
      rawOutput: req.body.rawOutput || null,
      safetyStatus: req.body.safetyStatus || "ALLOW",
      safetyReason: req.body.safetyReason || null,
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

// ─── Phase 3: TTS ───────────────────────────────────────────────────

router.post("/tts/enqueue", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["queueItemId", "text"]);
    const job = await ttsService.enqueue({
      queueItemId: req.body.queueItemId,
      text: req.body.text,
      voiceProfile: req.body.voiceProfile,
      channelId: req.body.channelId,
    });
    res.status(201).json({ ok: true, job });
  } catch (error) {
    next(error);
  }
});

router.post("/tts/complete", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["jobId"]);
    const result = await ttsService.completeSpeaking(req.body.jobId);
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/tts/fail", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["jobId"]);
    const result = await ttsService.failSpeaking(req.body.jobId, req.body.error);
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/tts/skip", async (_req, res, next) => {
  try {
    const result = await ttsService.skipCurrent();
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.get("/tts/state", (_req, res) => {
  res.json({ ok: true, ...ttsService.getCurrentState() });
});

// ─── Phase 4: Operator UI ──────────────────────────────────────────

// Dashboard v2 (enhanced with speech + pipeline state)
// NOTE: Primary /ui/dashboard is in routes/ui.js — this is the extended version
router.get("/ui/dashboard/v2", async (req, res, next) => {
  try {
    const channelId = req.query.channelId || "";
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

    const { getDashboard } = require("../services/queueService");
    const dashboard = await getDashboard(channelId, limit);

    const speech = ttsService.getCurrentState();

    res.json({
      ok: true,
      ...dashboard,
      speech,
      pipelineState: speech.speaking ? "speaking" : "idle",
    });
  } catch (error) {
    next(error);
  }
});

// Errors
router.get("/ui/errors", async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const result = await query(
      `SELECT * FROM system_errors ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    res.json({ ok: true, errors: result.rows });
  } catch (error) {
    next(error);
  }
});

// History
router.get("/ui/history", async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const result = await query(
      `SELECT r.id, r.final_output, r.safety_status, r.posted_to_twitch, r.posted_at,
              m.username, m.message_text, m.message_type
       FROM responses r
       JOIN queue_items qi ON qi.id = r.queue_item_id
       JOIN messages m ON m.id = qi.message_id
       ORDER BY r.posted_at DESC NULLS LAST
       LIMIT $1`,
      [limit]
    );
    res.json({ ok: true, history: result.rows });
  } catch (error) {
    next(error);
  }
});

// Settings
router.get("/ui/settings", async (_req, res, next) => {
  try {
    const active = await settingsService.getActive();
    res.json({ ok: true, ...active });
  } catch (error) {
    next(error);
  }
});

router.post("/ui/settings", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["settings"]);
    const revision = await settingsService.createRevision(
      req.body.settings,
      req.body.changedBy || "operator"
    );
    res.status(201).json({ ok: true, revision });
  } catch (error) {
    next(error);
  }
});

router.post("/ui/settings/undo", async (_req, res, next) => {
  try {
    const result = await settingsService.undo();
    if (!result.success) {
      return res.status(409).json({ ok: false, error: result.error });
    }
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/ui/settings/redo", async (_req, res, next) => {
  try {
    const result = await settingsService.redo();
    if (!result.success) {
      return res.status(409).json({ ok: false, error: result.error });
    }
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.get("/ui/settings/history", async (_req, res, next) => {
  try {
    const history = await settingsService.getHistory();
    res.json({ ok: true, history });
  } catch (error) {
    next(error);
  }
});

// Assignments
router.get("/ui/assignments", async (req, res, next) => {
  try {
    const channelId = req.query.channelId || "";
    const assignments = await assignmentService.list(channelId);
    res.json({ ok: true, assignments });
  } catch (error) {
    next(error);
  }
});

router.post("/ui/assignments", async (req, res, next) => {
  try {
    assertRequiredFields(req.body, ["channelId", "username", "assignmentType"]);
    const assignment = await assignmentService.upsert({
      channelId: req.body.channelId,
      userId: req.body.userId,
      username: req.body.username,
      assignmentType: req.body.assignmentType,
      notes: req.body.notes,
    });
    res.status(201).json({ ok: true, assignment });
  } catch (error) {
    next(error);
  }
});

router.delete("/ui/assignments/:id", async (req, res, next) => {
  try {
    const result = await assignmentService.remove(req.params.id);
    if (!result) {
      return res.status(404).json({ ok: false, error: "Assignment not found" });
    }
    res.json({ ok: true, removed: true });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
