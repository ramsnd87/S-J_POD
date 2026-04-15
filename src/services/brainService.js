/**
 * Brain Service — generates SAM's response for a queue item.
 *
 * Wraps the AI generation logic (Ollama / Anthropic / OpenAI-compatible)
 * with persona context, conversation history, and knowledge base enrichment.
 */

const { config } = require("../config");
const { buildKnowledgeContext } = require("./knowledgeBaseService");

const MAX_RESPONSE_LENGTH = 420;

function buildPersonaPrompt() {
  return config.ai.systemPrompt;
}

function buildMessages(queueItem, conversationHistory, knowledgeContext) {
  const systemParts = [buildPersonaPrompt()];
  if (knowledgeContext) {
    systemParts.push(knowledgeContext);
  }

  const messages = [{ role: "system", content: systemParts.join("\n\n") }];

  if (conversationHistory && conversationHistory.length > 0) {
    messages.push({
      role: "system",
      content: `[Continuing conversation with Twitch viewer "${queueItem.username}". Previous exchanges below.]`,
    });

    for (const turn of conversationHistory) {
      if (turn.role === "viewer") {
        messages.push({ role: "user", content: `${queueItem.username}: ${turn.text}` });
      } else if (turn.role === "sam") {
        messages.push({ role: "assistant", content: turn.text });
      }
    }
  }

  messages.push({ role: "user", content: `${queueItem.username}: ${queueItem.message_text}` });

  return messages;
}

/**
 * Generate a response for a queue item.
 *
 * @param {object} opts
 * @param {object} opts.queueItem - The queue item with username, message_text, channel_id
 * @param {Array}  opts.conversationHistory - Previous turns [{role, text}]
 * @param {boolean} opts.strict - If true, use stricter generation (for safety retry)
 * @returns {Promise<{text: string, promptSnapshot: string, rawOutput: string|null}>}
 */
async function generate({ queueItem, conversationHistory = [], strict = false }) {
  let knowledgeContext = "";
  try {
    knowledgeContext = await buildKnowledgeContext();
  } catch {
    // knowledge base unavailable
  }

  if (!config.ai.apiUrl || !config.ai.apiKey || !config.ai.model) {
    return {
      text: "Thanks for the message! I am live and listening.",
      promptSnapshot: "fallback:no_ai_config",
      rawOutput: null,
    };
  }

  const aiMessages = buildMessages(queueItem, conversationHistory, knowledgeContext);

  if (strict) {
    aiMessages[0].content += "\n\n[STRICT MODE: Be extra careful with your response. Keep it clean, friendly, and completely safe for a live broadcast. Avoid anything that could be misinterpreted.]";
  }

  const promptSnapshot = aiMessages
    .map((m) => `[${m.role}] ${m.content}`)
    .join("\n")
    .slice(0, 3000);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.ai.timeoutMs);

  try {
    const isAnthropic = config.ai.apiUrl.includes("anthropic.com");
    const headers = { "Content-Type": "application/json" };
    let body;

    if (isAnthropic) {
      headers["x-api-key"] = config.ai.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      const systemContent = aiMessages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n\n");
      const chatMessages = aiMessages.filter((m) => m.role !== "system");
      body = JSON.stringify({
        model: config.ai.model,
        system: systemContent,
        messages: chatMessages,
        temperature: strict ? 0.3 : 0.6,
        max_tokens: 240,
      });
    } else {
      headers["Authorization"] = `Bearer ${config.ai.apiKey}`;
      body = JSON.stringify({
        model: config.ai.model,
        messages: aiMessages,
        temperature: strict ? 0.3 : 0.6,
        max_tokens: 240,
      });
    }

    const response = await fetch(config.ai.apiUrl, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });

    const json = await response.json().catch(() => ({}));
    const rawOutput = JSON.stringify(json).slice(0, 3000);

    const aiText = String(
      json?.choices?.[0]?.message?.content ||
      json?.choices?.[0]?.text ||
      json?.content?.[0]?.text ||
      json?.output_text ||
      ""
    ).trim();

    if (!response.ok || !aiText) {
      throw new Error(`AI HTTP ${response.status}: empty or error response`);
    }

    const normalized = aiText.replace(/\s+/g, " ").trim().slice(0, MAX_RESPONSE_LENGTH);

    return { text: normalized, promptSnapshot, rawOutput };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { generate };
