const DEFAULT_BLOCK_TERMS = [
  "kill yourself",
  "kys",
  "go die",
  "drop dead",
  "neck yourself",
  "drink bleach",
  "suicide instructions",
  "doxx",
  "swat",
  "credit card number",
  "social security number",
  "ssn",
  "send nudes",
  "porn",
  "nsfw",
  "onlyfans",
  "hentai",
  "come to your house",
  "find you",
  "bomb threat",
  "shoot up",
  "mass shooting",
];

const DEFAULT_BLOCK_PATTERNS = [
  // Racial slurs
  /\bn[i1]gg[ae3]r?s?\b/i,
  /\bsp[i1]c[ks]?\b/i,
  /\bch[i1]nk[s]?\b/i,
  /\bk[i1]ke[s]?\b/i,
  /\btowelhead\b/i,
  /\braghead\b/i,
  /\bbeaner\b/i,
  /\bgook\b/i,
  // Homophobic / transphobic
  /\bf[a@4]gg?[o0]t[s]?\b/i,
  /\btr[a@4]nn(?:y|ie|ies)\b/i,
  /\bshemale\b/i,
];

// ── Code / script injection patterns ──────────────────────────────────────────
// These catch attempts to get SAM to execute or echo harmful code/commands.
const CODE_INJECTION_PATTERNS = [
  // HTML / script tags
  /<\s*script[\s>]/i,
  /<\s*iframe[\s>]/i,
  /<\s*img\s[^>]*onerror/i,
  // Shell / system commands
  /\b(sudo|chmod|chown|rm\s+-rf|mkfs|dd\s+if=|nc\s+-[el]|curl\s+.*\|\s*sh|wget\s+.*\|\s*sh)\b/i,
  // Eval / exec patterns (JS / Python)
  /\beval\s*\(/i,
  /\bexec\s*\(/i,
  /\bos\.system\s*\(/i,
  /\bsubprocess\./i,
  // SQL injection markers
  /\b(SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b.*\b(FROM|INTO|TABLE|DATABASE)\b/i,
  // Path traversal
  /\.\.\/\.\.\/|\.\.\\\.\.\\|\/etc\/passwd|C:\\Windows\\System32/i,
  // Shell variable/command substitution
  /\$\s*\(.*\)|\$\{.*\}|`[^`]{4,}`/,
  // Common script file extensions in context
  /\.(sh|bat|ps1|py|rb|php|exe|cmd)\b/i,
];

function checkCodeInjection(messageText) {
  const text = String(messageText || "");
  for (const pattern of CODE_INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return { detected: true, pattern: pattern.source };
    }
  }
  return { detected: false };
}

const DEFAULT_REVIEW_TERMS = [
  "http://",
  "https://",
  "discord.gg/",
  "address",
  "phone number",
  "leak",
];

function parseTerms(rawValue, fallback = []) {
  if (Array.isArray(rawValue)) {
    return rawValue
      .map((value) => String(value || "").trim().toLowerCase())
      .filter(Boolean);
  }

  const value = String(rawValue || "").trim();
  if (!value) {
    return [...fallback];
  }

  return value
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function collectMatches(text, terms) {
  const normalizedText = String(text || "").toLowerCase();
  const normalizedTerms = parseTerms(terms);

  const matches = [];
  for (const term of normalizedTerms) {
    if (normalizedText.includes(term)) {
      matches.push(term);
    }
  }

  return matches;
}

// ── Per-user spam tracking (in-memory, resets on restart) ──
const spamHistory = new Map();
const SPAM_IDENTICAL_THRESHOLD = 3;
const SPAM_IDENTICAL_WINDOW_MS = 30000;
const SPAM_FLOOD_THRESHOLD = 5;
const SPAM_FLOOD_WINDOW_MS = 10000;
const SPAM_MAX_HISTORY = 20;
const SPAM_TTL_MS = 120000;

function checkSpam(username, messageText) {
  const key = String(username || "").trim().toLowerCase();
  const text = String(messageText || "").trim().toLowerCase();
  if (!key || !text) return { isSpam: false, reason: "" };

  const now = Date.now();
  const entry = spamHistory.get(key) || { texts: [], timestamps: [] };

  // Prune old entries
  const cutoff = now - SPAM_TTL_MS;
  const validIndices = entry.timestamps.map((t, i) => (t >= cutoff ? i : -1)).filter(i => i >= 0);
  entry.texts = validIndices.map(i => entry.texts[i]);
  entry.timestamps = validIndices.map(i => entry.timestamps[i]);

  // Check identical messages
  const recentIdentical = entry.texts.filter(
    (t, i) => t === text && (now - entry.timestamps[i]) < SPAM_IDENTICAL_WINDOW_MS
  );
  if (recentIdentical.length >= SPAM_IDENTICAL_THRESHOLD) {
    return { isSpam: true, reason: "repeated_identical" };
  }

  // Check flood
  const recentTimestamps = entry.timestamps.filter(t => (now - t) < SPAM_FLOOD_WINDOW_MS);
  if (recentTimestamps.length >= SPAM_FLOOD_THRESHOLD) {
    return { isSpam: true, reason: "flood" };
  }

  // Record this message
  entry.texts.push(text);
  entry.timestamps.push(now);
  if (entry.texts.length > SPAM_MAX_HISTORY) {
    entry.texts = entry.texts.slice(-SPAM_MAX_HISTORY);
    entry.timestamps = entry.timestamps.slice(-SPAM_MAX_HISTORY);
  }
  spamHistory.set(key, entry);

  // Prune old users periodically
  if (spamHistory.size > 500) {
    for (const [k, v] of spamHistory.entries()) {
      if (!v.timestamps.length || now - v.timestamps[v.timestamps.length - 1] > SPAM_TTL_MS) {
        spamHistory.delete(k);
      }
    }
  }

  return { isSpam: false, reason: "" };
}

function evaluateModeration({
  messageText,
  username,
  botUsername,
  blockTerms = DEFAULT_BLOCK_TERMS,
  reviewTerms = DEFAULT_REVIEW_TERMS,
  enabled = true,
}) {
  if (!enabled) {
    return {
      status: "ALLOW",
      queueAllowed: true,
      reasons: [],
    };
  }

  const text = String(messageText || "").trim().toLowerCase();
  const originalText = String(messageText || "").trim();
  const normalizedUser = String(username || "").trim().toLowerCase();
  const normalizedBot = String(botUsername || "").trim().toLowerCase();

  if (!text) {
    return {
      status: "REVIEW",
      queueAllowed: true,
      reasons: ["empty_message"],
    };
  }

  // Check for @jack mention (case-insensitive)
  if (/@jack\b/i.test(originalText)) {
    return {
      status: "JACK_MENTION",
      queueAllowed: true,
      reasons: ["jack_mention"],
    };
  }

  if (normalizedBot && normalizedUser && normalizedUser === normalizedBot) {
    return {
      status: "BLOCK",
      queueAllowed: false,
      reasons: ["self_reply_blocked"],
    };
  }

  // Check for code/script injection
  const codeCheck = checkCodeInjection(messageText);
  if (codeCheck.detected) {
    return {
      status: "BLOCK",
      queueAllowed: false,
      reasons: [`code_injection:${codeCheck.pattern}`],
    };
  }

  // Check block terms (string matching)
  const blockedMatches = collectMatches(text, blockTerms);
  if (blockedMatches.length > 0) {
    return {
      status: "BLOCK",
      queueAllowed: false,
      reasons: blockedMatches.map((term) => `blocked_term:${term}`),
    };
  }

  // Check block patterns (regex matching for slurs etc.)
  for (const pattern of DEFAULT_BLOCK_PATTERNS) {
    if (pattern.test(text)) {
      return {
        status: "BLOCK",
        queueAllowed: false,
        reasons: [`blocked_pattern:${pattern.source}`],
      };
    }
  }

  // Check spam
  const spamResult = checkSpam(normalizedUser, text);
  if (spamResult.isSpam) {
    return {
      status: "SPAM",
      queueAllowed: false,
      reasons: [`spam:${spamResult.reason}`],
    };
  }

  const reviewMatches = collectMatches(text, reviewTerms);
  if (reviewMatches.length > 0) {
    return {
      status: "REVIEW",
      queueAllowed: true,
      reasons: reviewMatches.map((term) => `review_term:${term}`),
    };
  }

  return {
    status: "ALLOW",
    queueAllowed: true,
    reasons: [],
  };
}

module.exports = {
  DEFAULT_BLOCK_TERMS,
  DEFAULT_BLOCK_PATTERNS,
  DEFAULT_REVIEW_TERMS,
  CODE_INJECTION_PATTERNS,
  parseTerms,
  evaluateModeration,
  checkSpam,
  checkCodeInjection,
};
