const { config } = require("../config");
const { ingestTwitchEvent } = require("./queueService");
const { recordEvent } = require("./eventLogService");
const {
  startAutoResponder,
  stopAutoResponder,
  currentAutoResponderStatus,
} = require("./autoResponderService");

let tmi = null;
let client = null;

let _reconnectTimer = null;
let _manualDisconnect = false;

async function validateOAuthToken(rawPassword) {
  const token = String(rawPassword || "").replace(/^oauth:/i, "").trim();
  if (!token) return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch("https://id.twitch.tv/oauth2/validate", {
      headers: { Authorization: `OAuth ${token}` },
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return true; // network error — let tmi.js try anyway
  }
}

const state = {
  connected: false,
  connecting: false,
  channel: null,
  lastMessageAt: null,
  lastSentAt: null,
  lastError: null,
};

function detectPaidFromTags(tags) {
  const bits = Number(tags?.bits || 0);
  if (bits > 0) {
    return { messageType: "PAID", amountCents: bits };
  }

  return { messageType: "NORMAL", amountCents: null };
}

function normalizeChannel(channel) {
  return String(channel || "").replace(/^#/, "");
}

function currentStatus() {
  return {
    ...state,
    autoResponder: currentAutoResponderStatus(),
  };
}

function ensureConnectedClient() {
  if (!client || !state.connected) {
    throw new Error("Twitch client is not connected");
  }

  return client;
}

async function sendChatMessage(channelId, messageText) {
  const liveClient = ensureConnectedClient();

  const normalizedChannel = normalizeChannel(channelId || state.channel);
  if (!normalizedChannel) {
    throw new Error("Missing channel for chat send");
  }

  const cleanMessage = String(messageText || "").trim();
  if (!cleanMessage) {
    throw new Error("Cannot send empty message");
  }

  await liveClient.say(`#${normalizedChannel}`, cleanMessage);
  state.lastSentAt = new Date().toISOString();

  await recordEvent({
    channelId: normalizedChannel,
    component: "twitch-adapter",
    eventType: "TWITCH_MESSAGE_SENT",
    severity: "INFO",
    context: {
      preview: cleanMessage.slice(0, 180),
      length: cleanMessage.length,
    },
  });

  return {
    channel: normalizedChannel,
    sentAt: state.lastSentAt,
  };
}

async function connectTwitch(overrideChannel) {
  if (state.connected || state.connecting) {
    return currentStatus();
  }

  const username = config.twitch.botUsername;
  const password = config.twitch.botOauthToken;
  const channel = overrideChannel || config.twitch.channel;

  if (!username || !password || !channel) {
    throw new Error("Missing Twitch credentials. Set TWITCH_BOT_USERNAME, TWITCH_BOT_OAUTH_TOKEN, TWITCH_CHANNEL.");
  }

  // Validate the OAuth token before attempting connection
  const tokenOk = await validateOAuthToken(password);
  if (!tokenOk) {
    const clientId = config.twitch.clientId || "YOUR_CLIENT_ID";
    const regenUrl = `https://id.twitch.tv/oauth2/authorize?response_type=token&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent("https://localhost:3000")}&scope=chat%3Aread+chat%3Aedit`;
    const err = new Error(
      `Twitch OAuth token is expired or invalid. Regenerate at:\n    ${regenUrl}\n    Then update TWITCH_BOT_OAUTH_TOKEN in .env and restart.`
    );
    throw err;
  }

  _manualDisconnect = false;

  if (!tmi) {
    // Lazy load keeps boot quick and fails only when Twitch integration is used.
    tmi = require("tmi.js");
  }

  state.connecting = true;
  state.lastError = null;

  client = new tmi.Client({
    options: { debug: false },
    identity: { username, password },
    channels: [channel],
  });

  client.on("message", (incomingChannel, tags, message, self) => {
    // self=true means the message was sent by this bot via client.say() — skip it to avoid loops
    if (self) {
      return;
    }

    const paid = detectPaidFromTags(tags);
    const normalizedChannel = normalizeChannel(incomingChannel || channel);

    const event = {
      source_event_id: tags.id || `tmi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      channel_id: normalizedChannel,
      user_id: tags["user-id"] || tags.username || "unknown",
      username: tags["display-name"] || tags.username || "unknown",
      message_text: message,
      message_type: paid.messageType,
      amount_cents: paid.amountCents,
      created_at: new Date().toISOString(),
    };

    state.lastMessageAt = event.created_at;

    ingestTwitchEvent(event).catch((error) => {
      state.lastError = `ingest_failed: ${error.message}`;
      recordEvent({
        channelId: normalizedChannel,
        component: "twitch-adapter",
        eventType: "TWITCH_INGEST_FAILED",
        severity: "ERROR",
        context: {
          sourceEventId: event.source_event_id,
          error: error.message,
        },
      });
    });
  });

  client.on("disconnected", (reason) => {
    stopAutoResponder();

    state.connected = false;
    state.connecting = false;
    state.lastError = reason || "disconnected";

    recordEvent({
      channelId: normalizeChannel(channel),
      component: "twitch-adapter",
      eventType: "TWITCH_DISCONNECTED",
      severity: "WARN",
      context: { reason: reason || "unknown" },
    });

    // Auto-reconnect unless operator manually disconnected
    if (!_manualDisconnect) {
      const channelToReconnect = state.channel || normalizeChannel(channel);
      if (channelToReconnect) {
        if (_reconnectTimer) clearTimeout(_reconnectTimer);
        _reconnectTimer = setTimeout(async () => {
          _reconnectTimer = null;
          if (_manualDisconnect || state.connected) return;
          console.log("  ↻ Twitch: reconnecting to #" + channelToReconnect + "...");
          connectTwitch(channelToReconnect).catch((err) => {
            console.warn("  ⚠ Twitch: reconnect failed — " + err.message);
          });
        }, 10000);
      }
    }
  });

  client.on("connected", () => {
    state.connected = true;
    state.connecting = false;
    // Set channel here so getChannelId() is non-empty on the first auto-responder poll
    state.channel = normalizeChannel(channel);

    startAutoResponder({
      getChannelId: () => state.channel,
      sendChatMessage,
    });

    recordEvent({
      channelId: normalizeChannel(channel),
      component: "twitch-adapter",
      eventType: "TWITCH_CONNECTED",
      severity: "INFO",
      context: { channel: normalizeChannel(channel) },
    });
  });

  try {
    await client.connect();
    state.channel = normalizeChannel(channel);

    // Ensure responder is active after channel state is set.
    startAutoResponder({
      getChannelId: () => state.channel,
      sendChatMessage,
    });

    // Announce SAM's presence in chat
    sendChatMessage(state.channel, "Hey chat! SAM is online and ready. What's good? PogChamp").catch(() => {});

    return currentStatus();
  } catch (error) {
    stopAutoResponder();

    state.connected = false;
    state.connecting = false;
    state.lastError = error.message;

    await recordEvent({
      channelId: normalizeChannel(channel),
      component: "twitch-adapter",
      eventType: "TWITCH_CONNECT_FAILED",
      severity: "ERROR",
      context: { error: error.message },
    });

    throw error;
  }
}

async function disconnectTwitch() {
  _manualDisconnect = true;
  if (_reconnectTimer) {
    clearTimeout(_reconnectTimer);
    _reconnectTimer = null;
  }

  if (!client) {
    stopAutoResponder();

    state.connected = false;
    state.connecting = false;
    return currentStatus();
  }

  try {
    await client.disconnect();
  } catch (_error) {
    // Ignore disconnect errors so operator controls stay predictable.
  }

  const previousChannel = state.channel;

  stopAutoResponder();

  client = null;
  state.connected = false;
  state.connecting = false;
  state.channel = null;

  await recordEvent({
    channelId: previousChannel,
    component: "twitch-adapter",
    eventType: "TWITCH_DISCONNECT_REQUESTED",
    severity: "INFO",
    context: { channel: previousChannel },
  });

  return currentStatus();
}

const TIMEOUT_DURATION_SECONDS = 600; // 10 minutes

/**
 * Send a public warning to a user in chat.
 * SAM speaks it directly so the stream sees it.
 */
async function warnUser(channelId, username, reason) {
  if (!state.connected) return;
  const channel = normalizeChannel(channelId || state.channel);
  if (!channel) return;
  const msg = `@${username} ⚠️ Warning: ${reason}. One more violation and you'll be timed out.`;
  await sendChatMessage(channel, msg);
  await recordEvent({
    channelId: channel,
    component: "moderation",
    eventType: "USER_WARNED",
    severity: "WARN",
    context: { username, reason },
  });
}

/**
 * Timeout a user via Twitch's /timeout command (10 min default).
 */
async function timeoutUser(channelId, username, reason) {
  if (!state.connected) return;
  const channel = normalizeChannel(channelId || state.channel);
  if (!channel || !client) return;
  await client.timeout(`#${channel}`, username, TIMEOUT_DURATION_SECONDS, reason || "TOS violation");
  const msg = `@${username} has been timed out for ${TIMEOUT_DURATION_SECONDS / 60} minutes. Reason: ${reason || "TOS violation"}.`;
  await sendChatMessage(channel, msg);
  await recordEvent({
    channelId: channel,
    component: "moderation",
    eventType: "USER_TIMED_OUT",
    severity: "WARN",
    context: { username, reason, durationSeconds: TIMEOUT_DURATION_SECONDS },
  });
}

/**
 * Permanently ban a user via Twitch's /ban command.
 */
async function banUser(channelId, username, reason) {
  if (!state.connected) return;
  const channel = normalizeChannel(channelId || state.channel);
  if (!channel || !client) return;
  await client.ban(`#${channel}`, username, reason || "Repeated TOS violations");
  await recordEvent({
    channelId: channel,
    component: "moderation",
    eventType: "USER_BANNED",
    severity: "ERROR",
    context: { username, reason },
  });
}

module.exports = {
  connectTwitch,
  disconnectTwitch,
  currentStatus,
  sendChatMessage,
  warnUser,
  timeoutUser,
  banUser,
};
