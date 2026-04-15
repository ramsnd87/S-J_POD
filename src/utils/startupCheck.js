const { config } = require("../config");
const { isMemoryMode } = require("../db");
const { isOllamaRunning } = require("./ollamaLauncher");

async function runStartupChecks() {
  const warnings = [];
  const ready = [];

  // Database
  if (isMemoryMode()) {
    warnings.push("Database: IN-MEMORY mode (no PostgreSQL) — data will not persist after restart");
  } else {
    ready.push("Database: PostgreSQL connected");
  }

  // Twitch credentials
  if (!config.twitch.botUsername || !config.twitch.botOauthToken || !config.twitch.channel) {
    const missing = [];
    if (!config.twitch.botUsername) missing.push("TWITCH_BOT_USERNAME");
    if (!config.twitch.botOauthToken) missing.push("TWITCH_BOT_OAUTH_TOKEN");
    if (!config.twitch.channel) missing.push("TWITCH_CHANNEL");
    warnings.push(`Twitch NOT ready — missing: ${missing.join(", ")}`);
    warnings.push("  → Get your OAuth token at https://dev.twitch.tv/console (see .env for steps)");
  } else {
    ready.push(`Twitch ready — bot: ${config.twitch.botUsername}, channel: ${config.twitch.channel}`);
  }

  // AI configuration
  if (!config.ai.apiUrl || !config.ai.apiKey || !config.ai.model) {
    const missing = [];
    if (!config.ai.apiUrl) missing.push("SAM_AI_API_URL");
    if (!config.ai.apiKey) missing.push("SAM_AI_API_KEY");
    if (!config.ai.model) missing.push("SAM_AI_MODEL");
    warnings.push(`AI brain NOT configured — missing: ${missing.join(", ")}`);
    warnings.push("  → SAM will use smart fallback replies until AI is configured");
  } else {
    ready.push(`AI brain ready — model: ${config.ai.model}`);
  }

  // Ollama live health check
  const ollamaUp = await isOllamaRunning();
  if (ollamaUp) {
    ready.push("Ollama: running and reachable (SAM's brain is online)");
  } else {
    warnings.push("Ollama: NOT running — SAM's brain is offline");
    warnings.push("  → Run start-ollama.cmd or launch Ollama manually");
  }

  // Auto-responder
  if (config.autoResponder.enabled) {
    ready.push(`Auto-responder enabled — polling every ${config.autoResponder.pollMs}ms, memory: ${config.autoResponder.memorySize} messages`);
  } else {
    warnings.push("Auto-responder is DISABLED");
  }

  // Moderation
  if (config.moderation.enabled) {
    ready.push("Moderation enabled");
  }

  // Claude consultation
  if (config.anthropic && config.anthropic.apiKey) {
    ready.push(`Claude consultation ready — model: ${config.anthropic.model}`);
  } else {
    warnings.push("Claude consultation not configured (ANTHROPIC_API_KEY not set — optional)");
  }

  // Print report
  console.log("\n╔══════════════════════════════════════════════════╗");
  console.log("║           SAM AI Backend — Startup Check         ║");
  console.log("╚══════════════════════════════════════════════════╝");

  if (ready.length > 0) {
    for (const msg of ready) {
      console.log(`  ✓ ${msg}`);
    }
  }

  if (warnings.length > 0) {
    console.log("");
    for (const msg of warnings) {
      console.log(`  ⚠ ${msg}`);
    }
  }

  console.log("");
  console.log(`  Dashboard:  http://localhost:${config.port}/dashboard.html`);
  console.log(`  Health:     http://localhost:${config.port}/health`);
  console.log(`  Connect:    POST http://localhost:${config.port}/api/twitch/connect`);
  console.log("");

  return { ready, warnings };
}

module.exports = { runStartupChecks };
