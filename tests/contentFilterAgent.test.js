const test = require("node:test");
const assert = require("node:assert/strict");
const { checkRateLimit, checkMessageSize, __internals } = require("../src/services/contentFilterAgent");

// Reset rate-limit state between tests
function resetState() {
  __internals.userRequestLog.clear();
  __internals.globalRequestLog.length = 0;
}

test("checkMessageSize allows messages under limit", () => {
  const result = checkMessageSize("hello world");
  assert.equal(result.allowed, true);
});

test("checkMessageSize blocks messages over 500 chars", () => {
  const longMsg = "a".repeat(501);
  const result = checkMessageSize(longMsg);
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "message_too_long");
});

test("checkRateLimit allows normal traffic", () => {
  resetState();
  const result = checkRateLimit("viewer1");
  assert.equal(result.allowed, true);
});

test("checkRateLimit blocks user after exceeding per-user limit", () => {
  resetState();
  // Default per-user limit is 20/min
  for (let i = 0; i < 20; i++) {
    const r = checkRateLimit("spammer");
    assert.equal(r.allowed, true, `request ${i + 1} should be allowed`);
  }
  // 21st request should be blocked
  const blocked = checkRateLimit("spammer");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "user_rate_limit");
});

test("per-user rate limit does not affect other users", () => {
  resetState();
  // Fill up user A
  for (let i = 0; i < 20; i++) {
    checkRateLimit("userA");
  }
  // User B should still be fine
  const result = checkRateLimit("userB");
  assert.equal(result.allowed, true);
});

test("filter system prompt asks for YES/NO only", () => {
  const prompt = __internals.FILTER_SYSTEM_PROMPT;
  assert.ok(prompt.includes("YES"), "prompt should mention YES");
  assert.ok(prompt.includes("NO"), "prompt should mention NO");
  assert.ok(prompt.includes("Twitch"), "prompt should mention Twitch TOS");
});
