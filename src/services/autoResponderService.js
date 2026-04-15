const { config } = require("../config");
const { query } = require("../db");
const {
  getNextQueueItem,
  lockQueueItem,
  completeQueueItem,
  failQueueItem,
} = require("./queueService");
const { recordEvent } = require("./eventLogService");
const { buildKnowledgeContext } = require("./knowledgeBaseService");
const { evaluateOutgoing } = require("./contentFilterAgent");

const MAX_CHAT_MESSAGE_LENGTH = 420;
const DEDUPE_WINDOW_MS = 5 * 60 * 1000;

const channelReplyState = new Map();
const viewerMemory = new Map(); // stores { turns: [{role, text}], updatedAt }

const state = {
  running: false,
  processing: false,
  timer: null,
  lastReplyAt: null,
  lastError: null,
};

function currentAutoResponderStatus() {
  return {
    running: state.running,
    processing: state.processing,
    lastReplyAt: state.lastReplyAt,
    lastError: state.lastError,
    pollMs: config.autoResponder.pollMs,
  };
}

function normalizeReplyText(rawText) {
  const normalized = String(rawText || "")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    return "Thanks for the message - I am live and listening.";
  }

  return normalized.slice(0, MAX_CHAT_MESSAGE_LENGTH);
}

function viewerKey(channelId, username) {
  return `${String(channelId || "").toLowerCase()}::${String(username || "").toLowerCase()}`;
}

function pruneViewerMemory() {
  const ttlMs = config.autoResponder.memoryTtlMinutes * 60 * 1000;
  const now = Date.now();

  for (const [key, value] of viewerMemory.entries()) {
    if (!value || now - value.updatedAt > ttlMs) {
      viewerMemory.delete(key);
    }
  }
}

// Returns array of { role: "viewer"|"sam", text: "..." }
function getConversationHistory(queueItem) {
  pruneViewerMemory();

  const key = viewerKey(queueItem?.channel_id, queueItem?.username);
  const entry = viewerMemory.get(key);
  if (!entry) {
    return [];
  }

  return [...entry.turns];
}

// Backward-compatible: returns just viewer message strings
function getRecentViewerMessages(queueItem) {
  return getConversationHistory(queueItem)
    .filter((t) => t.role === "viewer")
    .map((t) => t.text);
}

function rememberViewerMessage(queueItem) {
  const text = String(queueItem?.message_text || "").trim();
  if (!text) {
    return;
  }

  pruneViewerMemory();

  const key = viewerKey(queueItem?.channel_id, queueItem?.username);
  const existing = viewerMemory.get(key) || { turns: [], updatedAt: 0 };

  existing.turns.push({ role: "viewer", text: text.slice(0, 240) });

  // Keep total turns within 2x memorySize (viewer + sam pairs)
  const maxTurns = config.autoResponder.memorySize * 2;
  if (existing.turns.length > maxTurns) {
    existing.turns = existing.turns.slice(-maxTurns);
  }

  existing.updatedAt = Date.now();
  viewerMemory.set(key, existing);
}

function rememberSamReply(channelId, username, replyText) {
  const text = String(replyText || "").trim();
  if (!text) {
    return;
  }

  const key = viewerKey(channelId, username);
  const existing = viewerMemory.get(key) || { turns: [], updatedAt: 0 };

  // Strip @username prefix from SAM's reply before storing
  const cleanReply = text.replace(/^@\S+\s*/, "").trim();
  existing.turns.push({ role: "sam", text: cleanReply.slice(0, 240) });

  const maxTurns = config.autoResponder.memorySize * 2;
  if (existing.turns.length > maxTurns) {
    existing.turns = existing.turns.slice(-maxTurns);
  }

  existing.updatedAt = Date.now();
  viewerMemory.set(key, existing);
}

// ─── Intent Detection (conversational) ──────────────────────────────

function detectIntent(messageText) {
  const text = String(messageText || "").trim().toLowerCase();

  if (!text) return "empty";

  // Casual / social conversation FIRST — these must beat "help" and "question"
  if (/^(hi|hello|hey|yo|sup|what'?s?\s*up|howdy|greetings)\b/.test(text)) return "greeting";
  if (/\b(how'?s?\s*it\s*going|how\s*are\s*you|how\s*you\s*doing|how\s*have\s*you\s*been|what'?s\s*good|what'?s\s*new)\b/.test(text)) return "casual";
  if (/\b(i'?m\s*(good|well|great|fine|ok|doing)|pretty\s*good|not\s*bad|been\s*good|been\s*well|doing\s*well)\b/.test(text)) return "casual";
  if (/^(bye|gotta go|leaving|peace|later|cya|see ya|goodnight|gn)\b/.test(text)) return "farewell";
  if (/\b(thanks|thank you|thx|ty|appreciate)\b/.test(text)) return "thanks";
  if (/\b(lol|lmao|haha|rofl|dead|💀|😂)\b/.test(text)) return "funny";
  if (/\b(gg|hype|let'?s\s*go|pog|pogchamp|clutch|goat|w\b|dub)\b/.test(text)) return "hype";

  // Gaming topics — SAM should have opinions
  if (/\b(bg3|baldur'?s?\s*gate|witcher|elden\s*ring|zelda|gta|minecraft|fortnite|valorant|apex|league|overwatch|diablo|ff14|ffxiv|wow|destiny|halo|cod|call\s*of\s*duty|cyberpunk|starfield|palworld|helldivers|lethal\s*company)\b/.test(text)) return "gaming";
  if (/\b(game|play|stream|gaming|controller|console|pc\s*gaming)\b/.test(text)) return "gaming";
  if (/\b(act\s*\d*|quest|boss|dungeon|raid|pvp|pve|co-?op|multiplayer|campaign|story\s*mode|level|chapter|dlc|expansion|mod)\b/.test(text)) return "gaming";
  if (/\b(build|loadout|setup|gear|class|spec|perk|weapon|armor)\b/.test(text)) return "build";

  // Knowledge / opinion topics (AFTER gaming so game opinions stay in gaming)
  if (/\b(what\s*do\s*you\s*think|your\s*opinion|you\s*prefer|what'?s?\s*your\s*fav)\b/.test(text)) return "opinion";
  if (/\b(do\s*you\s*like|you\s*like)\b/.test(text) && !/\b(act|game|play|quest|boss|level)\b/.test(text)) return "opinion";
  if (/\b(recommend|suggest|should\s*i|best|top|favorite|fav)\b/.test(text)) return "recommend";
  if (/\b(vs|versus|compare|better|difference)\b/.test(text)) return "compare";
  if (/\b(explain|what\s*is|what'?s\s*a|define|meaning)\b/.test(text)) return "explain";

  // Help / troubleshooting (narrower — only real problems, not casual "how's it going")
  if (/\b(bug|error|crash|broken|fix|issue|problem|glitch)\b/.test(text)) return "troubleshoot";
  if (/\b(stuck|can'?t|cannot|won'?t|not\s*working|help\s*me)\b/.test(text)) return "help";
  if (/\b(tip|trick|advice|strategy|strat|guide)\b/.test(text)) return "advice";

  // Music / movies / food / other interests
  if (/\b(song|music|album|artist|band|playlist|beat|rap|rock|hip\s*hop|lo-?fi)\b/.test(text)) return "music";
  if (/\b(movie|film|show|series|netflix|anime|manga|watch)\b/.test(text)) return "media";
  if (/\b(food|eat|cook|recipe|pizza|burger|taco|sushi|hungry|snack)\b/.test(text)) return "food";

  if (text.endsWith("?")) return "question";
  return "chat";
}

// ─── Fallback Templates (conversational, gives real answers) ────────

const INTENT_TEMPLATES = {
  empty: [
    "I caught that — send it again!",
    "Looks like the message got cut off. Drop it again.",
  ],
  greeting: [
    "Hey! Welcome in, good to see you. How is it going?",
    "Yo what's up! Glad you are here. What are we getting into today?",
    "Hey hey! Good vibes in here today. What is on your mind?",
  ],
  casual: [
    "I am doing great honestly, just vibing and hanging out with chat. What about you, what are you up to?",
    "Doing good! Just chilling and talking with everyone. Anything fun going on with you?",
    "Living the dream over here! It has been a solid day. What have you been up to?",
    "Can't complain! Stream has been fun today. How is your day going?",
  ],
  farewell: [
    "Good hanging with you! Take it easy and come back anytime.",
    "Peace! It was fun chatting. See you next time!",
    "Later! Thanks for stopping by, always good to have you here.",
  ],
  thanks: [
    "Anytime! That is what I am here for.",
    "You got it! Glad I could help.",
    "Of course! Hit me up anytime you need something.",
  ],
  funny: [
    "Okay that actually got me, not gonna lie.",
    "Chat is in rare form today, I love it.",
    "The comedic timing is immaculate right now.",
  ],
  hype: [
    "Let's GO! That was clean!",
    "Absolute W, the energy right now is unreal.",
    "You love to see it! We are on a roll today.",
  ],
  gaming: [
    "Oh that is a solid game! I am a fan. Honestly the story is what makes it — the gameplay loop keeps you hooked too.",
    "Great taste! That one has been getting a lot of love for good reason. What part are you at?",
    "Ooh yes, I love talking about that. There is so much to dig into — the community has been going crazy over it too.",
    "That is one of those games that just hits different. I could talk about it all day honestly.",
    "Solid choice! Have you been playing it long or just getting started?",
  ],
  build: [
    "For builds, I always say start with something well-rounded and then specialize once you know your playstyle. What kind of vibe do you go for — aggressive, tanky, or more support?",
    "The meta right now favors going aggressive early, but honestly play what feels fun. What are you running currently?",
    "Good call asking about builds. The best ones usually come down to synergy between your skills and gear. What are you working with?",
  ],
  opinion: [
    "Honestly? I think it comes down to personal taste, but if I had to pick I would go with the one that has the most replay value.",
    "That is a great question. I have strong feelings about that actually — I tend to go with whatever has the best community around it.",
    "Real talk, I think both sides have merit but I am leaning one way for sure. What is your take on it?",
  ],
  recommend: [
    "If you are looking for something solid, you honestly cannot go wrong with the classics in that space. They are popular for a reason.",
    "I would say try the one that matches your vibe — there is no wrong answer, but some just click better depending on what you enjoy.",
    "Oh I have got opinions on this one. Honestly it depends on what you have liked before — that usually points you in the right direction.",
  ],
  compare: [
    "Honestly both are great but they serve different purposes. It is like comparing apples and oranges — depends what you are looking for.",
    "That is the eternal debate! I think it depends on your priorities. Both have passionate fans for good reason.",
    "Real talk, they each have their strengths. One might edge out the other depending on your specific use case though.",
  ],
  explain: [
    "So basically, the short version is that it is one of those things that sounds complicated but is actually pretty straightforward once you see it in action.",
    "Good question! Think of it this way — it is designed to make things easier even though it looks complex at first.",
    "The simple explanation is that it works by building on a few key ideas. Once those click, everything else makes sense.",
  ],
  troubleshoot: [
    "That is annoying but fixable. Usually when that happens it is one of a few common things. Have you tried restarting it fresh?",
    "Okay I have seen that before. Nine times out of ten it is a settings or update issue. When did it start happening?",
    "That is a known issue actually. The fix is usually simpler than you would think — let me know what you have tried so far.",
  ],
  help: [
    "I got you, let's figure this out. Walk me through what is happening.",
    "No worries, we will sort it out. Give me the quick version of what is going on.",
    "I can definitely help with that. What have you tried so far?",
  ],
  advice: [
    "Biggest tip I can give — keep it simple at first and build from there. Overcomplicating things early is the number one mistake.",
    "Here is something most people overlook: consistency beats perfection every time. Just keep at it and the results come.",
    "Pro tip — focus on the fundamentals first. Everything else is just optimization on top of a solid foundation.",
  ],
  music: [
    "Oh I love talking music! There is so much good stuff out right now. What kind of vibe are you feeling?",
    "Music is everything honestly. I have been hearing a lot of good stuff lately. What have you been listening to?",
    "Great taste! Music can make or break a stream too. What genre do you usually go for?",
  ],
  media: [
    "Oh nice, I am always looking for something new to watch. Have you been binging anything good lately?",
    "That is a solid pick! The story in that one really hits. What part are you at — no spoilers though!",
    "I love a good show. There is honestly so much good content right now it is hard to keep up. What caught your eye?",
  ],
  food: [
    "Okay now we are talking! Food is one of my favorite topics. You cannot go wrong with a good meal.",
    "I am always hungry honestly. That sounds amazing though. What is your go-to order?",
    "Great taste! Food chat is always welcome here. What is the best thing you have eaten recently?",
  ],
  question: [
    "That is a great question honestly. From what I know, it usually comes down to a few key factors.",
    "Oh good question! I have actually thought about this before. Short answer — it depends, but I can break it down.",
    "Interesting one! The answer is not always obvious but here is how I think about it.",
  ],
  chat: [
    "That is cool honestly. I am always down to talk about whatever. What else is on your mind?",
    "I feel that! Good stuff. What else have you been up to?",
    "For real though, that is interesting. Tell me more about that.",
    "I hear you! The vibe in chat today is great. Keep it coming.",
  ],
};

function seededIndex(seed, length) {
  const source = String(seed || "");
  let hash = 0;
  for (let i = 0; i < source.length; i += 1) {
    hash = (hash * 31 + source.charCodeAt(i)) >>> 0;
  }
  return length === 0 ? 0 : hash % length;
}

function buildFallbackReply(queueItem, recentViewerMessages = []) {
  const messageText = String(queueItem?.message_text || "").trim();
  const intent = detectIntent(messageText);
  const templates = INTENT_TEMPLATES[intent] || INTENT_TEMPLATES.chat;

  // Use a random index so responses feel more natural across messages
  const idx = Math.floor(Math.random() * templates.length);
  const reply = templates[idx];

  return normalizeReplyText(reply);
}

function dedupeReply(channelId, candidateMessage) {
  const channel = String(channelId || "").toLowerCase();
  const clean = normalizeReplyText(candidateMessage);
  const now = Date.now();

  const previous = channelReplyState.get(channel);
  let finalMessage = clean;

  if (previous && previous.text.toLowerCase() === clean.toLowerCase() && now - previous.at <= DEDUPE_WINDOW_MS) {
    finalMessage = normalizeReplyText(`${clean} Drop one more detail so I can make this specific to you.`);
  }

  channelReplyState.set(channel, { text: finalMessage, at: now });
  return finalMessage;
}

// ─── AI Prompt Construction (conversation-aware) ────────────────────

function buildAiMessages(queueItem, conversationHistory, knowledgeContext) {
  const systemParts = [config.ai.systemPrompt];

  if (knowledgeContext) {
    systemParts.push(knowledgeContext);
  }

  const messages = [
    { role: "system", content: systemParts.join("\n\n") },
  ];

  // Build conversation history as proper back-and-forth turns
  if (conversationHistory.length > 0) {
    // Add a context preamble so the AI knows this is a continuing conversation
    const contextNote = `[Continuing conversation with Twitch viewer "${queueItem.username}". Previous exchanges below.]`;
    messages.push({ role: "system", content: contextNote });

    for (const turn of conversationHistory) {
      if (turn.role === "viewer") {
        messages.push({ role: "user", content: `${queueItem.username}: ${turn.text}` });
      } else if (turn.role === "sam") {
        messages.push({ role: "assistant", content: turn.text });
      }
    }
  }

  // Current message (the one we need to reply to)
  messages.push({ role: "user", content: `${queueItem.username}: ${queueItem.message_text}` });

  return messages;
}

// ─── Direct Chat (operator ↔ SAM, no Twitch) ────────────────────────

async function generateDirectReply(messageText, conversationHistory = []) {
  const fakeQueueItem = {
    username: "Operator",
    message_text: String(messageText || "").trim(),
    channel_id: "direct",
  };

  if (!fakeQueueItem.message_text) {
    return { text: "Send me a message and I'll respond!", source: "empty" };
  }

  let knowledgeContext = "";
  try {
    knowledgeContext = await buildKnowledgeContext();
  } catch {
    // knowledge base unavailable, continue without it
  }

  if (!config.ai.apiUrl || !config.ai.apiKey || !config.ai.model) {
    // Fallback to template replies
    const recentViewerMessages = conversationHistory
      .filter((t) => t.role === "viewer" || t.role === "operator")
      .map((t) => t.text);
    return {
      text: buildFallbackReply(fakeQueueItem, recentViewerMessages),
      source: "fallback:no_ai_config",
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.ai.timeoutMs);

  try {
    // Build messages with training context prefix
    const systemParts = [config.ai.systemPrompt];
    if (knowledgeContext) {
      systemParts.push(knowledgeContext);
    }
    systemParts.push(
      "[You are now in a private 1-on-1 training session with your operator. " +
      "They may teach you new topics, test your knowledge, or have a conversation. " +
      "Be yourself — warm, knowledgeable, and engaged. " +
      "You can give longer answers here than on Twitch since this is a private session. " +
      "If the operator teaches you something, acknowledge it and show you understand.]"
    );

    const messages = [{ role: "system", content: systemParts.join("\n\n") }];

    for (const turn of conversationHistory) {
      if (turn.role === "operator") {
        messages.push({ role: "user", content: turn.text });
      } else if (turn.role === "sam") {
        messages.push({ role: "assistant", content: turn.text });
      }
    }

    messages.push({ role: "user", content: fakeQueueItem.message_text });

    const isAnthropic = config.ai.apiUrl.includes("anthropic.com");
    const headers = { "Content-Type": "application/json" };
    let body;

    if (isAnthropic) {
      headers["x-api-key"] = config.ai.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      const systemContent = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const chatMessages = messages.filter((m) => m.role !== "system");
      body = JSON.stringify({
        model: config.ai.model,
        system: systemContent,
        messages: chatMessages,
        temperature: 0.7,
        max_tokens: 600,
      });
    } else {
      headers["Authorization"] = `Bearer ${config.ai.apiKey}`;
      body = JSON.stringify({
        model: config.ai.model,
        messages,
        temperature: 0.7,
        max_tokens: 600,
      });
    }

    const response = await fetch(config.ai.apiUrl, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });

    const json = await response.json().catch(() => ({}));

    const aiText =
      json?.choices?.[0]?.message?.content ||
      json?.choices?.[0]?.text ||
      json?.content?.[0]?.text ||
      json?.output_text ||
      "";

    if (!response.ok || !String(aiText || "").trim()) {
      return {
        text: buildFallbackReply(fakeQueueItem),
        source: `fallback:ai_http_${response.status}`,
      };
    }

    return {
      text: String(aiText).trim(),
      source: "ai",
    };
  } catch (error) {
    const reason = error?.name === "AbortError" ? "timeout" : error.message;
    return {
      text: buildFallbackReply(fakeQueueItem),
      source: `fallback:${reason}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function generateReplyFromAi(queueItem, conversationHistory = []) {
  const recentViewerMessages = conversationHistory
    .filter((t) => t.role === "viewer")
    .map((t) => t.text);

  if (!config.ai.apiUrl || !config.ai.apiKey || !config.ai.model) {
    return {
      text: buildFallbackReply(queueItem, recentViewerMessages),
      promptSnapshot: "fallback:no_ai_config",
      rawOutput: null,
      source: "fallback",
    };
  }

  // Load knowledge base context for enriched replies
  let knowledgeContext = "";
  try {
    knowledgeContext = await buildKnowledgeContext();
  } catch {
    // knowledge base unavailable, continue without it
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.ai.timeoutMs);

  try {
    const aiMessages = buildAiMessages(queueItem, conversationHistory, knowledgeContext);
    const promptSnapshot = aiMessages.map((m) => `[${m.role}] ${m.content}`).join("\n").slice(0, 3000);

    // Detect API provider to send correct headers and body format
    const isAnthropic = config.ai.apiUrl.includes("anthropic.com");

    const headers = { "Content-Type": "application/json" };
    let body;

    if (isAnthropic) {
      headers["x-api-key"] = config.ai.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      // Anthropic format: system is a top-level field, not in messages array
      const systemContent = aiMessages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const chatMessages = aiMessages.filter((m) => m.role !== "system");
      body = JSON.stringify({
        model: config.ai.model,
        system: systemContent,
        messages: chatMessages,
        temperature: 0.6,
        max_tokens: 240,
      });
    } else {
      headers["Authorization"] = `Bearer ${config.ai.apiKey}`;
      body = JSON.stringify({
        model: config.ai.model,
        messages: aiMessages,
        temperature: 0.6,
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

    // Support both OpenAI and Anthropic response formats
    const aiText =
      json?.choices?.[0]?.message?.content ||  // OpenAI format
      json?.choices?.[0]?.text ||               // Legacy completion format
      json?.content?.[0]?.text ||               // Anthropic format
      json?.output_text ||                      // Other
      "";

    if (!response.ok || !String(aiText || "").trim()) {
      const errMsg = `ai_http_${response.status}`;
      return {
        text: buildFallbackReply(queueItem, recentViewerMessages),
        promptSnapshot,
        rawOutput: JSON.stringify(json).slice(0, 3000),
        source: `fallback:${errMsg}`,
      };
    }

    return {
      text: normalizeReplyText(aiText),
      promptSnapshot,
      rawOutput: JSON.stringify(json).slice(0, 3000),
      source: "ai",
    };
  } catch (error) {
    const reason = error?.name === "AbortError" ? "timeout" : error.message;
    return {
      text: buildFallbackReply(queueItem, recentViewerMessages),
      promptSnapshot: `fallback:error:${reason}`,
      rawOutput: null,
      source: `fallback:${reason}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function generateJackMentionResponse(queueItem) {
  // Custom response for @jack mentions - tells audience Jack will respond
  const replyOptions = [
    "Hey chat! Jack is being called! Jack, you up?",
    "Yo Jack's being summoned in chat. Jack, someone needs you!",
    "Alright chat, we got a Jack mention. Jack, you seeing this?",
    "Jack alert! Chat is calling for Jack. Jack, you there?",
  ];

  const idx = Math.floor(Math.random() * replyOptions.length);
  return normalizeReplyText(replyOptions[idx]);
}

function composeChatMessage(queueItem, replyText) {
  const username = String(queueItem?.username || "").trim();
  const cleanReply = normalizeReplyText(replyText);

  if (!username || username.toLowerCase() === "unknown") {
    return cleanReply;
  }

  const prefixedName = `@${username}`;
  if (cleanReply.toLowerCase().startsWith(prefixedName.toLowerCase())) {
    return cleanReply;
  }

  return `${prefixedName} ${cleanReply}`;
}

async function storeResponseRow({
  queueItemId,
  promptSnapshot,
  rawOutput,
  finalOutput,
  safetyStatus,
  safetyReason,
  postedToTwitch,
}) {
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
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $7 THEN date_trunc('milliseconds', NOW()) ELSE NULL END)
    `,
    [
      queueItemId,
      promptSnapshot,
      rawOutput,
      finalOutput,
      safetyStatus,
      safetyReason,
      postedToTwitch,
    ]
  );
}

async function processQueueOnce({ getChannelId, sendChatMessage }) {
  if (state.processing) {
    return;
  }

  const channelId = String(getChannelId?.() || "").trim();
  if (!channelId) {
    return;
  }

  state.processing = true;

  let queueItem = null;
  try {
    const nextItem = await getNextQueueItem(channelId);
    if (!nextItem) {
      return;
    }

    const locked = await lockQueueItem(nextItem.id, config.autoResponder.workerId);
    if (!locked) {
      return;
    }

    queueItem = { ...nextItem, ...locked };

    // Check for @jack mention - special handling
    let generated;
    if (queueItem.moderation_status === "JACK_MENTION") {
      const jackResponse = generateJackMentionResponse(queueItem);
      generated = {
        text: jackResponse,
        promptSnapshot: "[JACK_MENTION special case]",
        rawOutput: null,
        source: "jack_mention",
      };
    } else {
      // Get full conversation history (viewer messages + SAM replies)
      const conversationHistory = getConversationHistory(queueItem);
      generated = await generateReplyFromAi(queueItem, conversationHistory);
    }

    const composed = composeChatMessage(queueItem, generated.text);
    let finalMessage = dedupeReply(channelId, composed);

    // ── Outgoing Safety Gate ─────────────────────────────────────
    // Every response must pass the outgoing content filter before
    // being posted to Twitch or spoken via TTS. Fail-open: if the
    // safety check times out or errors, post anyway (matches the
    // existing contentFilterAgent fail-open pattern).
    let safetyStatus = queueItem.moderation_status || "ALLOW";
    let safetyReason = queueItem.moderation_reason || null;

    try {
      const safetyResult = await evaluateOutgoing({
        responseText: finalMessage,
        channelId,
        username: queueItem.username,
      });

      if (!safetyResult.allowed) {
        // Regenerate once with stricter intent
        const conversationHistory2 = getConversationHistory(queueItem);
        const strict = await generateReplyFromAi(queueItem, conversationHistory2);
        const strictComposed = composeChatMessage(queueItem, strict.text);
        const strictMessage = dedupeReply(channelId, strictComposed);

        const retryResult = await evaluateOutgoing({
          responseText: strictMessage,
          channelId,
          username: queueItem.username,
        });

        if (!retryResult.allowed) {
          // Both attempts rejected — use safe fallback
          finalMessage = composeChatMessage(queueItem,
            config.moderation.safeFallbackReply || "Thanks for the message!"
          );
          safetyStatus = "BLOCKED_OUTGOING";
          safetyReason = `safety_rejected: ${safetyResult.reason || "outgoing_unsafe"}`;

          await recordEvent({
            channelId,
            component: "auto-responder",
            eventType: "OUTGOING_SAFETY_REJECTED",
            severity: "WARN",
            messageId: queueItem.message_id,
            queueItemId: queueItem.id,
            context: { reason: safetyResult.reason, retryReason: retryResult.reason },
          });
        } else {
          finalMessage = strictMessage;
          safetyStatus = "ALLOW_STRICT";
          safetyReason = "regenerated_strict";
        }
      }
    } catch (safetyError) {
      // Fail-open: if safety check errors/times out, post the response anyway
      // This matches contentFilterAgent's existing fail-open design
      safetyStatus = "ALLOW_FAILOPEN";
      safetyReason = `safety_error: ${safetyError.message || "unknown"}`;
    }

    await sendChatMessage(channelId, finalMessage);

    await storeResponseRow({
      queueItemId: queueItem.id,
      promptSnapshot: generated.promptSnapshot,
      rawOutput: generated.rawOutput,
      finalOutput: finalMessage,
      safetyStatus,
      safetyReason,
      postedToTwitch: true,
    });

    await completeQueueItem(queueItem.id);

    // Remember BOTH the viewer's message and SAM's reply for context continuity
    rememberViewerMessage(queueItem);
    rememberSamReply(channelId, queueItem.username, finalMessage);

    state.lastReplyAt = new Date().toISOString();
    state.lastError = null;

    await recordEvent({
      channelId,
      component: "auto-responder",
      eventType: "RESPONSE_SENT",
      severity: "INFO",
      messageId: queueItem.message_id,
      queueItemId: queueItem.id,
      context: {
        source: generated.source,
        intent: detectIntent(queueItem.message_text),
        workerId: config.autoResponder.workerId,
      },
    });
  } catch (error) {
    state.lastError = error.message;

    if (queueItem?.id) {
      rememberViewerMessage(queueItem);

      await storeResponseRow({
        queueItemId: queueItem.id,
        promptSnapshot: "send_failed",
        rawOutput: null,
        finalOutput: null,
        safetyStatus: "ERROR",
        safetyReason: error.message,
        postedToTwitch: false,
      }).catch(() => {});

      await failQueueItem(queueItem.id, error.message).catch(() => {});

      await recordEvent({
        channelId,
        component: "auto-responder",
        eventType: "RESPONSE_SEND_FAILED",
        severity: "ERROR",
        messageId: queueItem.message_id,
        queueItemId: queueItem.id,
        context: {
          error: error.message,
          workerId: config.autoResponder.workerId,
        },
      }).catch(() => {});
    }
  } finally {
    state.processing = false;
  }
}

function startAutoResponder({ getChannelId, sendChatMessage }) {
  if (!config.autoResponder.enabled) {
    state.running = false;
    return currentAutoResponderStatus();
  }

  if (state.running) {
    return currentAutoResponderStatus();
  }

  state.running = true;
  state.lastError = null;

  state.timer = setInterval(() => {
    processQueueOnce({ getChannelId, sendChatMessage }).catch((error) => {
      state.lastError = error.message;
    });
  }, config.autoResponder.pollMs);

  processQueueOnce({ getChannelId, sendChatMessage }).catch((error) => {
    state.lastError = error.message;
  });

  return currentAutoResponderStatus();
}

function stopAutoResponder() {
  if (state.timer) {
    clearInterval(state.timer);
  }

  state.timer = null;
  state.running = false;
  state.processing = false;

  return currentAutoResponderStatus();
}

module.exports = {
  startAutoResponder,
  stopAutoResponder,
  currentAutoResponderStatus,
  generateDirectReply,
  __internals: {
    detectIntent,
    buildFallbackReply,
    composeChatMessage,
    dedupeReply,
    buildAiMessages,
  },
};
