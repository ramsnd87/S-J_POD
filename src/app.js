const express = require("express");
const path = require("path");
const apiRoutes = require("./routes/api");
const uiRoutes = require("./routes/ui");
const twitchRoutes = require("./routes/twitch");
const operatorRoutes = require("./routes/operator");

const app = express();

app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "sam-backend" });
});

app.use("/api", apiRoutes);
app.use("/api", uiRoutes);
app.use("/api", twitchRoutes);
app.use("/api", operatorRoutes);

app.use((error, _req, res, _next) => {
  const status = error.statusCode || 500;
  res.status(status).json({
    ok: false,
    error: error.message || "Internal server error",
  });
});

module.exports = { app };
