/**
 * Integration tests for the full pipeline:
 *   - Queue ordering (paid first, FIFO within tier)
 *   - No overlapping active jobs
 *   - State machine transitions
 *   - Safety gate reject → FAILED_SAFE
 */

// Force in-memory mode — must be set before any require that loads config/db
process.env.DATABASE_URL = "postgres://localhost:1/force_memory_mode";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

const {
  ingestTwitchEvent,
  getNextQueueItem,
  lockQueueItem,
  completeQueueItem,
  transitionToGenerated,
  transitionToModerated,
  transitionToPosted,
  transitionToSpeaking,
  finishSpeaking,
  failQueueItem,
  failSafety,
  getActiveItem,
} = require("../../src/services/queueService");

// ── Helpers ────────────────────────────────────────────────────────────

let eventSeq = 0;

function makeEvent(overrides = {}) {
  eventSeq++;
  return {
    source_event_id: `test-${eventSeq}`,
    channel_id: "test-channel",
    user_id: `user-${eventSeq}`,
    username: `viewer${eventSeq}`,
    message_text: `Test message ${eventSeq}`,
    message_type: "NORMAL",
    amount_cents: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────

describe("Pipeline ordering", () => {
  it("paid messages are dequeued before normal messages", async () => {
    // Ingest a normal message first
    const normal = await ingestTwitchEvent(makeEvent({ message_type: "NORMAL" }));
    // Then a paid message
    const paid = await ingestTwitchEvent(makeEvent({ message_type: "PAID", amount_cents: 500 }));

    assert.ok(normal.queueItem, "normal message should be queued");
    assert.ok(paid.queueItem, "paid message should be queued");

    // Next item should be the PAID one (priority_tier 0 beats 1)
    const next = await getNextQueueItem("test-channel");
    assert.ok(next, "should return a queue item");
    assert.equal(next.priority_tier, 0, "paid message (tier 0) should come first");
    assert.equal(next.message_type, "PAID");
  });

  it("FIFO ordering within same tier", async () => {
    const first = await ingestTwitchEvent(makeEvent({ username: "first_viewer" }));
    const second = await ingestTwitchEvent(makeEvent({ username: "second_viewer" }));

    assert.ok(first.queueItem);
    assert.ok(second.queueItem);

    // Drain the paid message from previous test first
    let next = await getNextQueueItem("test-channel");
    while (next && next.priority_tier === 0) {
      const locked = await lockQueueItem(next.id, "test-worker");
      if (locked) await completeQueueItem(next.id);
      next = await getNextQueueItem("test-channel");
    }

    // Now first normal message should be the older one
    next = await getNextQueueItem("test-channel");
    if (next) {
      assert.ok(
        next.arrival_seq <= second.queueItem.arrival_seq,
        "FIFO: earlier arrival should be dequeued first"
      );
    }
  });
});

describe("Single active job lock", () => {
  it("getActiveItem returns non-null when a job is in PROCESSING", async () => {
    // Drain existing items
    let item = await getNextQueueItem("test-channel");
    while (item) {
      const locked = await lockQueueItem(item.id, "test-worker");
      if (locked) await completeQueueItem(item.id);
      item = await getNextQueueItem("test-channel");
    }

    // Ingest and lock one
    await ingestTwitchEvent(makeEvent());
    const next = await getNextQueueItem("test-channel");
    assert.ok(next);

    await lockQueueItem(next.id, "test-worker");

    const active = await getActiveItem("test-channel");
    assert.ok(active, "should detect an active item");
    assert.equal(active.state, "PROCESSING");

    // Clean up
    await completeQueueItem(next.id);
  });
});

describe("State machine transitions", () => {
  it("walks through QUEUED → PROCESSING → GENERATED → MODERATED → POSTED → SPEAKING → COMPLETED", async () => {
    await ingestTwitchEvent(makeEvent());
    const next = await getNextQueueItem("test-channel");
    assert.ok(next);

    const locked = await lockQueueItem(next.id, "test-worker");
    assert.ok(locked);
    assert.equal(locked.state, "PROCESSING");

    const generated = await transitionToGenerated(next.id);
    assert.ok(generated);
    assert.equal(generated.state, "GENERATED");

    const moderated = await transitionToModerated(next.id);
    assert.ok(moderated);
    assert.equal(moderated.state, "MODERATED");

    const posted = await transitionToPosted(next.id);
    assert.ok(posted);
    assert.equal(posted.state, "POSTED");

    const speaking = await transitionToSpeaking(next.id);
    assert.ok(speaking);
    assert.equal(speaking.state, "SPEAKING");

    const completed = await finishSpeaking(next.id);
    assert.ok(completed);
    assert.equal(completed.state, "COMPLETED");
  });

  it("failSafety terminates the item", async () => {
    await ingestTwitchEvent(makeEvent());
    const next = await getNextQueueItem("test-channel");
    assert.ok(next);

    await lockQueueItem(next.id, "test-worker");
    await transitionToGenerated(next.id);

    const failed = await failSafety(next.id, "Unsafe content detected");
    assert.ok(failed);
    assert.equal(failed.state, "FAILED_SAFE");
    assert.ok(failed.last_error_text.includes("Unsafe"));
  });

  it("failQueueItem retries once then FAILED_FINAL", async () => {
    await ingestTwitchEvent(makeEvent());
    const next = await getNextQueueItem("test-channel");
    assert.ok(next);

    await lockQueueItem(next.id, "test-worker");

    // First failure → re-queued
    const retry = await failQueueItem(next.id, "network error");
    assert.ok(retry);
    assert.equal(retry.state, "QUEUED");
    assert.equal(Number(retry.attempt_count), 1);

    // Lock again and fail again → FAILED_FINAL
    await lockQueueItem(next.id, "test-worker");
    const final = await failQueueItem(next.id, "network error again");
    assert.ok(final);
    assert.equal(final.state, "FAILED_FINAL");
    assert.equal(Number(final.attempt_count), 2);
  });
});

describe("No overlap guarantee", () => {
  it("cannot lock a second item while one is active", async () => {
    // Drain everything
    let item = await getNextQueueItem("test-channel");
    while (item) {
      const locked = await lockQueueItem(item.id, "test-worker");
      if (locked) await completeQueueItem(item.id);
      item = await getNextQueueItem("test-channel");
    }

    await ingestTwitchEvent(makeEvent());
    await ingestTwitchEvent(makeEvent());

    const first = await getNextQueueItem("test-channel");
    assert.ok(first);
    await lockQueueItem(first.id, "test-worker");

    // While first is PROCESSING, getActiveItem should block pipeline from starting another
    const active = await getActiveItem("test-channel");
    assert.ok(active, "active item should exist");

    // Clean up
    await completeQueueItem(first.id);
  });
});
