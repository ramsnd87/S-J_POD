/**
 * Dispatch Service — sends SAM's approved response to Twitch chat
 * and records it in the responses table.
 */

const { query } = require("../db");

function getTwitchAdapter() {
  return require("./twitchAdapter");
}

/**
 * Post a response to Twitch chat and persist it.
 *
 * @param {object} opts
 * @param {string} opts.channelId
 * @param {string} opts.username - Viewer username (for @mention prefix)
 * @param {string} opts.queueItemId
 * @param {string} opts.finalOutput - The text to post
 * @param {string} opts.promptSnapshot
 * @param {string|null} opts.rawOutput
 * @param {string} opts.safetyStatus
 * @param {string|null} opts.safetyReason
 * @returns {Promise<{posted: boolean, sentAt: string|null}>}
 */
async function dispatch({
  channelId,
  username,
  queueItemId,
  finalOutput,
  promptSnapshot,
  rawOutput,
  safetyStatus,
  safetyReason,
}) {
  const { sendChatMessage } = getTwitchAdapter();

  // Prefix with @username
  const cleanUsername = String(username || "").trim();
  let message = String(finalOutput || "").trim();
  if (cleanUsername && !message.toLowerCase().startsWith(`@${cleanUsername.toLowerCase()}`)) {
    message = `@${cleanUsername} ${message}`;
  }

  let posted = false;
  let sentAt = null;

  try {
    await sendChatMessage(channelId, message);
    posted = true;
    sentAt = new Date().toISOString();
  } catch (err) {
    // Store the failed attempt but don't throw yet — record it first
    posted = false;
  }

  // Persist the response row
  await query(
    `
    INSERT INTO responses (
      queue_item_id,
      prompt_snapshot,
      raw_output,
      final_output,
      safety_status,
      safety_reason,
      posted_to_twitch,
      posted_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `,
    [
      queueItemId,
      promptSnapshot,
      rawOutput,
      message,
      safetyStatus || "ALLOW",
      safetyReason || null,
      posted,
      sentAt,
    ]
  );

  if (!posted) {
    throw new Error("Failed to send message to Twitch chat");
  }

  return { posted, sentAt };
}

module.exports = { dispatch };
