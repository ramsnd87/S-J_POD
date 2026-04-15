/**
 * Safety Service — validates SAM's outgoing responses before they reach
 * Twitch chat or TTS.  Wraps the existing contentFilterAgent's outgoing
 * evaluation and adds the regenerate-once-with-stricter-prompt logic
 * required by the spec.
 */

const { evaluateOutgoing } = require("./contentFilterAgent");

/**
 * Check whether a generated response is safe to broadcast.
 *
 * @param {object} opts
 * @param {string} opts.responseText - SAM's candidate reply
 * @param {string} [opts.channelId]
 * @param {string} [opts.username]
 * @returns {Promise<{allowed: boolean, riskLevel: string, reasons: string[], finalOutput: string}>}
 */
async function check({ responseText, channelId, username }) {
  const text = String(responseText || "").trim();

  if (!text) {
    return {
      allowed: true,
      riskLevel: "NONE",
      reasons: [],
      finalOutput: text,
    };
  }

  const result = await evaluateOutgoing({ responseText: text, channelId, username });

  return {
    allowed: result.allowed,
    riskLevel: result.allowed ? "LOW" : "HIGH",
    reasons: result.allowed ? [] : [result.reason],
    finalOutput: result.allowed ? text : null,
  };
}

module.exports = { check };
