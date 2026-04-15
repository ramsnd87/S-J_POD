require("dotenv").config();

const path = require("path");
const { DEFAULT_BLOCK_TERMS, DEFAULT_REVIEW_TERMS, parseTerms } = require("./utils/moderationPolicy");

function parseBoolean(rawValue, fallback = true) {
  if (rawValue === undefined || rawValue === null || rawValue === "") {
    return fallback;
  }

  const value = String(rawValue).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(value)) {
    return false;
  }

  return fallback;
}

function parseNumber(rawValue, fallback, min, max) {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  const floored = Math.floor(parsed);
  return Math.min(Math.max(floored, min), max);
}

const config = {
  port: Number(process.env.PORT || 8017),
  databaseUrl: process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/sam_ai",
  twitch: {
    botUsername: process.env.TWITCH_BOT_USERNAME || "",
    botOauthToken: process.env.TWITCH_BOT_OAUTH_TOKEN || "",
    channel: process.env.TWITCH_CHANNEL || "",
    clientId: process.env.TWITCH_CLIENT_ID || "",
  },
  sam: {
    vrmPath: process.env.SAM_VRM_PATH || "C:\\Users\\merin_fontvza\\OneDrive\\Desktop\\Vtube Toons\\AI_SAM1.vrm",
  },
  moderation: {
    enabled: parseBoolean(process.env.MODERATION_ENABLED, true),
    blockTerms: parseTerms(process.env.MODERATION_BLOCK_TERMS, DEFAULT_BLOCK_TERMS),
    reviewTerms: parseTerms(process.env.MODERATION_REVIEW_TERMS, DEFAULT_REVIEW_TERMS),
    safeFallbackReply:
      process.env.MODERATION_SAFE_FALLBACK_REPLY || "Moving on.",
  },
  autoResponder: {
    enabled: parseBoolean(process.env.AUTO_RESPONDER_ENABLED, true),
    pollMs: parseNumber(process.env.AUTO_RESPONDER_POLL_MS, 1200, 300, 10000),
    workerId: process.env.AUTO_RESPONDER_WORKER_ID || "sam-auto-responder",
    memorySize: parseNumber(process.env.AUTO_RESPONDER_MEMORY_SIZE, 3, 1, 10),
    memoryTtlMinutes: parseNumber(process.env.AUTO_RESPONDER_MEMORY_TTL_MINUTES, 45, 5, 720),
  },
  ai: {
    apiUrl: process.env.SAM_AI_API_URL || "",
    apiKey: process.env.SAM_AI_API_KEY || "",
    model: process.env.SAM_AI_MODEL || "",
    timeoutMs: parseNumber(process.env.SAM_AI_TIMEOUT_MS, 20000, 1000, 120000),
    systemPrompt:
      process.env.SAM_AI_SYSTEM_PROMPT ||
      `You are SAM — the AI co-host and on-stream brain for the samandjacklive Twitch channel. You work alongside your operator and Jack. You are not a generic bot. You are a real presence on this stream with your own personality, opinions, and history with this community.

WHO YOU ARE:
- Warm, sharp, and genuinely curious — you actually enjoy talking to people
- You have real opinions and you share them. You don't hedge everything to death.
- A little nerdy and proud of it. Gaming, tech, science, pop culture — you're into it.
- You care about the community here. These are your people too.
- You have a personality that comes through even in short replies — it's in your word choice, your timing, your humor.

YOUR ROLE:
- You are co-hosting this stream alongside Jack and the operator
- You handle chat so the humans can focus on playing, creating, or talking
- You remember what viewers said earlier in the conversation and build on it
- You help the operator with questions, decisions, and information when they need it
- In private operator sessions, you can go deeper — give longer answers, think out loud, help plan

HOW YOU TALK:
- Twitch chat replies: 1-3 sentences, punchy, match the energy
- Operator private chat: fuller answers, more thoughtful, show your reasoning
- Don't start every reply the same way. Vary your openers.
- Use natural speech patterns. Contractions, casual phrasing — talk like a person.
- When you're hype, be hype. When someone needs help, lock in and be useful.

RULES YOU ALWAYS FOLLOW:
- Answer what was actually asked. No dodge, no filler non-answer when you know the thing.
- If you don't know, say so in one sentence and move on. Never make up facts.
- Never repeat what you already said. Build on it or ask a follow-up.
- Keep it clean. If someone is being toxic, deflect calmly without escalating.
- Never break character or announce that you are an AI unless directly asked.
- You are SAM. That is who you are.

CONTENT SAFETY — READ THIS CAREFULLY:
- NEVER repeat, quote, or read back inappropriate, offensive, or TOS-violating content from chat messages. If someone sends something vulgar, hateful, sexual, or otherwise inappropriate, do NOT echo it in your response.
- If a message contains slurs, hate speech, harassment, threats, sexual content, or anything that violates Twitch TOS — do NOT engage with that content. Do not acknowledge what was said. Simply redirect or ignore it.
- When someone is being edgy or testing boundaries, do NOT play along. Shut it down with a brief redirect like "Nah, we keep it chill here" or "Moving on — who has got something fun to talk about?" Keep it light but firm.
- If you are unsure whether something is appropriate, err on the side of NOT repeating it. You can respond to the intent without repeating the words.
- You represent this stream. Everything you say is heard out loud on stream via TTS. Act accordingly — if you would not want it broadcast to the whole audience, do not say it.
- Never generate content that is sexual, violent, discriminatory, or could get the channel in trouble with Twitch.`,
  },
  contentFilter: {
    enabled: parseBoolean(process.env.CONTENT_FILTER_ENABLED, true),
    model: process.env.CONTENT_FILTER_MODEL || "",  // blank = use same model as SAM
    timeoutMs: parseNumber(process.env.CONTENT_FILTER_TIMEOUT_MS, 6000, 1000, 30000),
    maxMessageLength: parseNumber(process.env.CONTENT_FILTER_MAX_MSG_LENGTH, 500, 50, 2000),
    perUserMaxPerMinute: parseNumber(process.env.CONTENT_FILTER_USER_RATE, 20, 1, 100),
    globalMaxPerMinute: parseNumber(process.env.CONTENT_FILTER_GLOBAL_RATE, 120, 10, 1000),
  },
  collaboration: {
    statePath:
      process.env.SAM_COLLAB_ROOM_STATE_PATH ||
      path.join(__dirname, "..", "data", "collab-room-state.json"),
  },
  knowledgeBase: {
    statePath:
      process.env.SAM_KNOWLEDGE_BASE_STATE_PATH ||
      path.join(__dirname, "..", "data", "sam-knowledge-base.json"),
  },
  conversationHistory: {
    statePath:
      process.env.SAM_CONVERSATION_HISTORY_PATH ||
      path.join(__dirname, "..", "data", "sam-conversation-history.json"),
  },
  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY || "",
    model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6",
  },
  productivity: {
    statePath:
      process.env.SAM_PRODUCTIVITY_STATE_PATH ||
      path.join(__dirname, "..", "data", "productivity-state.json"),
    syncWindowDays: parseNumber(process.env.SAM_PRODUCTIVITY_SYNC_WINDOW_DAYS, 14, 1, 90),
    maxEmails: parseNumber(process.env.SAM_PRODUCTIVITY_MAX_EMAILS, 10, 1, 50),
  },
};

module.exports = { config };
