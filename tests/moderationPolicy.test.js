const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateModeration, parseTerms } = require("../src/utils/moderationPolicy");

test("self replies are blocked", () => {
  const result = evaluateModeration({
    messageText: "hello from bot",
    username: "SamBot",
    botUsername: "sambot",
  });

  assert.equal(result.status, "BLOCK");
  assert.equal(result.queueAllowed, false);
  assert.deepEqual(result.reasons, ["self_reply_blocked"]);
});

test("configured blocked terms stop queueing", () => {
  const result = evaluateModeration({
    messageText: "please doxx that player",
    username: "viewer1",
    botUsername: "sam",
    blockTerms: ["doxx"],
    reviewTerms: [],
  });

  assert.equal(result.status, "BLOCK");
  assert.equal(result.queueAllowed, false);
  assert.deepEqual(result.reasons, ["blocked_term:doxx"]);
});

test("configured review terms flag but still allow queueing", () => {
  const result = evaluateModeration({
    messageText: "check this link https://example.com",
    username: "viewer2",
    botUsername: "sam",
    blockTerms: [],
    reviewTerms: ["https://"],
  });

  assert.equal(result.status, "REVIEW");
  assert.equal(result.queueAllowed, true);
  assert.deepEqual(result.reasons, ["review_term:https://"]);
});

test("clean messages are allowed", () => {
  const result = evaluateModeration({
    messageText: "what build should I run for this boss?",
    username: "viewer3",
    botUsername: "sam",
    blockTerms: ["doxx"],
    reviewTerms: ["https://"],
  });

  assert.equal(result.status, "ALLOW");
  assert.equal(result.queueAllowed, true);
  assert.deepEqual(result.reasons, []);
});

test("parseTerms falls back when env value is empty", () => {
  const terms = parseTerms("", ["fallback-term"]);
  assert.deepEqual(terms, ["fallback-term"]);
});
