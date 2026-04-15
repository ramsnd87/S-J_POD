const express = require("express");
const { connectTwitch, disconnectTwitch, currentStatus } = require("../services/twitchAdapter");

const router = express.Router();

router.get("/twitch/status", (_req, res) => {
  res.json({ ok: true, status: currentStatus() });
});

router.post("/twitch/connect", async (req, res, next) => {
  try {
    const status = await connectTwitch(req.body?.channel);
    res.json({ ok: true, status });
  } catch (error) {
    next(error);
  }
});

router.post("/twitch/disconnect", async (_req, res, next) => {
  try {
    const status = await disconnectTwitch();
    res.json({ ok: true, status });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
