/**
 * WebSocket Broadcaster — sends real-time state events to connected clients.
 *
 * Events:
 *   pipeline_state  — { state: "idle"|"thinking"|"speaking"|"failed", ... }
 *   speech_state    — { state: "speaking"|"idle", text, jobId, ... }
 *   tts_enqueued    — { jobId, text, ... }
 *   queue_update    — { action, queueItemId, ... }
 *   error           — { component, message, ... }
 */

const WebSocket = require("ws");

let wss = null;

/**
 * Attach a WebSocket server to an existing HTTP server.
 * @param {http.Server} server
 */
function attach(server) {
  wss = new WebSocket.Server({ server, path: "/ws" });

  wss.on("connection", (ws) => {
    // Send initial state on connect
    ws.send(JSON.stringify({
      type: "connected",
      timestamp: new Date().toISOString(),
      message: "SAM pipeline WebSocket connected",
    }));

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw);
        // Client can send heartbeat pings
        if (msg.type === "ping") {
          ws.send(JSON.stringify({ type: "pong", timestamp: new Date().toISOString() }));
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on("error", () => {
      // Swallow per-client errors
    });
  });

  return wss;
}

/**
 * Broadcast a message to all connected clients.
 * @param {object} data - Event payload (must include `type` field)
 */
function broadcast(data) {
  if (!wss) return;

  const payload = JSON.stringify(data);

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

/**
 * Get count of connected clients.
 */
function clientCount() {
  if (!wss) return 0;
  let count = 0;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) count++;
  }
  return count;
}

module.exports = { attach, broadcast, clientCount };
