const fs = require("fs/promises");
const path = require("path");
const { config } = require("../config");

const STATE_PATH = config.knowledgeBase
  ? config.knowledgeBase.statePath
  : path.join(__dirname, "..", "..", "data", "sam-knowledge-base.json");

const CONVERSATION_PATH = config.conversationHistory
  ? config.conversationHistory.statePath
  : path.join(__dirname, "..", "..", "data", "sam-conversation-history.json");

const DEFAULT_CATEGORIES = [
  "gaming",
  "tech",
  "music",
  "movies-tv",
  "food",
  "fitness",
  "science",
  "business",
  "personal",
  "stream",
  "general",
];

function nowIso() {
  return new Date().toISOString();
}

function makeId() {
  return `kb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ─── State Management ────────────────────────────────────────────────

let writeQueue = Promise.resolve();

async function loadState() {
  try {
    const raw = await fs.readFile(STATE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return normalizeState(parsed);
  } catch {
    return createDefaultState();
  }
}

async function saveState(state) {
  writeQueue = writeQueue.then(async () => {
    const dir = path.dirname(STATE_PATH);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2), "utf8");
  });
  return writeQueue;
}

function createDefaultState() {
  const now = nowIso();
  return {
    version: 1,
    categories: [...DEFAULT_CATEGORIES],
    topics: [],
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeState(state) {
  if (!state || typeof state !== "object") {
    return createDefaultState();
  }

  return {
    version: state.version || 1,
    categories: Array.isArray(state.categories)
      ? state.categories
      : [...DEFAULT_CATEGORIES],
    topics: Array.isArray(state.topics) ? state.topics : [],
    createdAt: state.createdAt || nowIso(),
    updatedAt: state.updatedAt || nowIso(),
  };
}

// ─── Topic CRUD ──────────────────────────────────────────────────────

async function listTopics(filters = {}) {
  const state = await loadState();
  let topics = [...state.topics];

  if (filters.category) {
    topics = topics.filter((t) => t.category === filters.category);
  }
  if (filters.enabled !== undefined) {
    topics = topics.filter((t) => t.enabled === filters.enabled);
  }

  return { topics, categories: state.categories };
}

async function getTopic(topicId) {
  const state = await loadState();
  return state.topics.find((t) => t.id === topicId) || null;
}

async function addTopic(payload) {
  const state = await loadState();
  const now = nowIso();

  const topic = {
    id: makeId(),
    title: String(payload.title || "").trim(),
    category: String(payload.category || "general").trim().toLowerCase(),
    content: String(payload.content || "").trim(),
    examples: Array.isArray(payload.examples) ? payload.examples : [],
    enabled: payload.enabled !== false,
    source: String(payload.source || "operator").trim(),
    createdAt: now,
    updatedAt: now,
  };

  if (!topic.title) {
    throw new Error("Topic title is required.");
  }
  if (!topic.content) {
    throw new Error("Topic content is required.");
  }

  // Add category if new
  if (!state.categories.includes(topic.category)) {
    state.categories.push(topic.category);
  }

  state.topics.push(topic);
  state.updatedAt = now;
  await saveState(state);

  return topic;
}

async function updateTopic(topicId, payload) {
  const state = await loadState();
  const idx = state.topics.findIndex((t) => t.id === topicId);
  if (idx === -1) {
    throw new Error(`Topic "${topicId}" not found.`);
  }

  const existing = state.topics[idx];
  const now = nowIso();

  const updated = {
    ...existing,
    title: payload.title !== undefined ? String(payload.title).trim() : existing.title,
    category: payload.category !== undefined ? String(payload.category).trim().toLowerCase() : existing.category,
    content: payload.content !== undefined ? String(payload.content).trim() : existing.content,
    examples: Array.isArray(payload.examples) ? payload.examples : existing.examples,
    enabled: payload.enabled !== undefined ? payload.enabled : existing.enabled,
    updatedAt: now,
  };

  if (!state.categories.includes(updated.category)) {
    state.categories.push(updated.category);
  }

  state.topics[idx] = updated;
  state.updatedAt = now;
  await saveState(state);

  return updated;
}

async function deleteTopic(topicId) {
  const state = await loadState();
  const before = state.topics.length;
  state.topics = state.topics.filter((t) => t.id !== topicId);

  if (state.topics.length === before) {
    throw new Error(`Topic "${topicId}" not found.`);
  }

  state.updatedAt = nowIso();
  await saveState(state);

  return { deleted: true, topicId };
}

// ─── Knowledge Context for AI Prompts ────────────────────────────────

async function buildKnowledgeContext() {
  const state = await loadState();
  const enabled = state.topics.filter((t) => t.enabled);

  if (enabled.length === 0) {
    return "";
  }

  const lines = ["[SAM's Learned Knowledge — use this to give informed, specific answers]"];

  // Group by category
  const grouped = new Map();
  for (const topic of enabled) {
    const cat = topic.category || "general";
    if (!grouped.has(cat)) {
      grouped.set(cat, []);
    }
    grouped.get(cat).push(topic);
  }

  for (const [category, topics] of grouped) {
    lines.push(`\n## ${category.toUpperCase()}`);
    for (const topic of topics) {
      lines.push(`- ${topic.title}: ${topic.content}`);
      if (topic.examples && topic.examples.length > 0) {
        for (const ex of topic.examples) {
          if (ex.question && ex.answer) {
            lines.push(`  Q: "${ex.question}" → A: "${ex.answer}"`);
          }
        }
      }
    }
  }

  // Cap at ~4000 chars to leave room in the context window
  const full = lines.join("\n");
  return full.slice(0, 4000);
}

// ─── Direct Chat (Operator ↔ SAM 1-on-1) ────────────────────────────

const MAX_HISTORY_TURNS = 40;
let conversationCache = null; // loaded lazily, kept in sync with disk
let convWriteQueue = Promise.resolve();

async function loadConversationHistory() {
  if (conversationCache !== null) {
    return conversationCache;
  }
  try {
    const raw = await fs.readFile(CONVERSATION_PATH, "utf8");
    const parsed = JSON.parse(raw);
    conversationCache = Array.isArray(parsed) ? parsed : [];
  } catch {
    conversationCache = [];
  }
  return conversationCache;
}

async function persistConversationHistory(turns) {
  const dir = path.dirname(CONVERSATION_PATH);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(CONVERSATION_PATH, JSON.stringify(turns, null, 2), "utf8");
}

function scheduleConversationSave(turns) {
  convWriteQueue = convWriteQueue.then(() => persistConversationHistory(turns)).catch(() => {});
}

async function getTrainingHistory() {
  const turns = await loadConversationHistory();
  return [...turns];
}

async function addTrainingTurn(role, text) {
  const turns = await loadConversationHistory();
  turns.push({
    role,
    text: String(text || "").trim(),
    timestamp: nowIso(),
  });

  if (turns.length > MAX_HISTORY_TURNS) {
    turns.splice(0, turns.length - MAX_HISTORY_TURNS);
  }

  scheduleConversationSave(turns);
}

async function clearTrainingHistory() {
  conversationCache = [];
  scheduleConversationSave([]);
}

module.exports = {
  listTopics,
  getTopic,
  addTopic,
  updateTopic,
  deleteTopic,
  buildKnowledgeContext,
  getTrainingHistory,
  addTrainingTurn,
  clearTrainingHistory,
  DEFAULT_CATEGORIES,
};
