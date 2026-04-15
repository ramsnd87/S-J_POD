const express = require("express");
const { getDashboard } = require("../services/queueService");
const { getRecentEventLogs } = require("../services/eventLogService");
const { currentStatus } = require("../services/twitchAdapter");
const { config } = require("../config");

const router = express.Router();

function parseLimit(rawLimit, fallback, max) {
  const parsed = Number(rawLimit);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(Math.floor(parsed), 1), max);
}

router.get("/ui/dashboard", async (req, res, next) => {
  try {
    const { channelId, limit, eventLimit } = req.query;
    if (!channelId) {
      return res.status(400).json({ ok: false, error: "channelId is required" });
    }

    const parsedLimit = parseLimit(limit, 20, 100);
    const parsedEventLimit = parseLimit(eventLimit, 25, 100);

    const dashboard = await getDashboard(channelId, parsedLimit);
    const events = await getRecentEventLogs(channelId, parsedEventLimit);

    res.json({
      ok: true,
      channelId,
      speakingState: "idle",
      twitch: currentStatus(),
      sam: {
        vrmPath: config.sam.vrmPath,
      },
      events,
      ...dashboard,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
