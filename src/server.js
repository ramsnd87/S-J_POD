const http = require("http");
const { app } = require("./app");
const { config } = require("./config");
const { runStartupChecks } = require("./utils/startupCheck");
const { ensureOllamaRunning } = require("./utils/ollamaLauncher");
const { connectTwitch } = require("./services/twitchAdapter");
const { attach: attachWs, broadcast } = require("./services/websocketBroadcaster");
const pipelineWorker = require("./services/pipelineWorker");
const ttsService = require("./services/ttsService");

const server = http.createServer(app);

// Attach WebSocket server for real-time pipeline state
attachWs(server);

// Wire broadcaster into pipeline and TTS
pipelineWorker.setBroadcaster(broadcast);
ttsService.setBroadcaster(broadcast);

server.listen(config.port, async () => {
  console.log(`sam-backend listening on port ${config.port}`);
  console.log(`  WebSocket available at ws://localhost:${config.port}/ws`);
  await ensureOllamaRunning();
  await runStartupChecks();

  // Auto-connect to Twitch if credentials are present in .env
  if (config.twitch.botUsername && config.twitch.botOauthToken && config.twitch.channel) {
    try {
      await connectTwitch();
      console.log(`  ✓ Twitch: auto-connected to #${config.twitch.channel}`);
    } catch (err) {
      console.warn(`  ⚠ Twitch: auto-connect failed — ${err.message}`);
      console.warn("    → Check your TWITCH_BOT_OAUTH_TOKEN in .env (may be expired)");
      console.warn("    → Or connect manually from the dashboard");
    }
  }
});
