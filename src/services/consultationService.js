/**
 * Consultation Service
 *
 * When SAM is unsure, she can ask Claude (Anthropic API) for a better answer.
 * Requires ANTHROPIC_API_KEY in .env.
 *
 * If no key is configured the service returns a graceful "not available" result
 * so nothing breaks when the key is absent.
 */

const { config } = require("../config");

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const CONSULTATION_TIMEOUT_MS = 30000;
const MAX_RESPONSE_TOKENS = 600;

const CONSULTATION_SYSTEM_PROMPT = `You are Claude, an AI assistant being consulted by SAM — an AI VTuber co-host on the Twitch channel samandjacklive. SAM needs your help answering a question or clarifying something for the stream.

Give a clear, helpful answer that SAM can use directly. Keep it concise — SAM will relay this to the operator or use it to form her own reply. If the question is about facts, be accurate and honest about uncertainty. If it's about strategy or opinions, be thoughtful and direct.

Context: This is a private consultation between agents, not a public Twitch message.`;

function isAvailable() {
  return Boolean(config.anthropic && config.anthropic.apiKey);
}

async function generateConsultationReply(question, context = "") {
  if (!isAvailable()) {
    return {
      answer: null,
      available: false,
      reason: "No ANTHROPIC_API_KEY configured. Add it to .env to enable Claude consultation.",
    };
  }

  const userContent = context
    ? `Context from SAM: ${context}\n\nQuestion: ${question}`
    : question;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONSULTATION_TIMEOUT_MS);

  try {
    const response = await fetch(ANTHROPIC_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.anthropic.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: config.anthropic.model || "claude-sonnet-4-6",
        system: CONSULTATION_SYSTEM_PROMPT,
        messages: [{ role: "user", content: userContent }],
        max_tokens: MAX_RESPONSE_TOKENS,
        temperature: 0.5,
      }),
      signal: controller.signal,
    });

    const json = await response.json().catch(() => ({}));
    const text = json?.content?.[0]?.text || "";

    if (!response.ok || !text.trim()) {
      return {
        answer: null,
        available: true,
        reason: `Claude API error ${response.status}: ${json?.error?.message || "empty response"}`,
      };
    }

    return {
      answer: text.trim(),
      available: true,
      reason: null,
    };
  } catch (err) {
    return {
      answer: null,
      available: true,
      reason: err?.name === "AbortError" ? "Request timed out" : err.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { generateConsultationReply, isAvailable };
