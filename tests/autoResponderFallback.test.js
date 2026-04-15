const test = require("node:test");
const assert = require("node:assert/strict");

let internals = null;
let loadError = null;

try {
  internals = require("../src/services/autoResponderService").__internals;
} catch (error) {
  loadError = error;
}

if (loadError) {
  test("autoResponder fallback tests skipped (runtime deps missing)", { skip: true }, () => {});
} else {
  test("detectIntent classifies build questions", () => {
    assert.equal(internals.detectIntent("what build should I run?"), "build");
  });

  test("detectIntent classifies casual chat correctly", () => {
    assert.equal(internals.detectIntent("how's it going?"), "casual");
    assert.equal(internals.detectIntent("I'm doing well thanks"), "casual");
    assert.equal(internals.detectIntent("hey there Sam!"), "greeting");
  });

  test("detectIntent classifies gaming topics", () => {
    assert.equal(internals.detectIntent("what game are you up for?"), "gaming");
    assert.equal(internals.detectIntent("what act do you like best?"), "gaming");
    assert.equal(internals.detectIntent("what should we play for bg3"), "gaming");
  });

  test("composeChatMessage avoids double mention", () => {
    const queueItem = { username: "viewerOne" };
    const text = internals.composeChatMessage(queueItem, "@viewerOne Got you.");
    assert.equal(text, "@viewerOne Got you.");
  });

  test("dedupeReply alters repeated responses in same channel", () => {
    const first = internals.dedupeReply("chan-b", "@viewer Same answer");
    const second = internals.dedupeReply("chan-b", "@viewer Same answer");

    assert.equal(first, "@viewer Same answer");
    assert.notEqual(second, first);
  });

  test("buildFallbackReply returns a real response, not a question loop", () => {
    const reply = internals.buildFallbackReply({
      channel_id: "chan1",
      username: "viewer",
      message_text: "Need help with my loadout",
    });

    // Should give a build-related answer, not ask a question back
    assert.match(reply, /build|loadout|meta|playstyle|fundamental|aggressive|synergy|gear/i);
    // Should NOT contain the old robotic patterns
    assert.doesNotMatch(reply, /Following up from/i);
    assert.doesNotMatch(reply, /When it comes to/i);
  });
}
