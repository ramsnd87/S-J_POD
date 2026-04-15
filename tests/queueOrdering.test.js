const test = require("node:test");
const assert = require("node:assert/strict");
const { getNextByPriorityAndFifo, compareQueueItems } = require("../src/utils/queueOrdering");

test("paid item is selected before normal item", () => {
  const items = [
    { id: "n1", priority_tier: 1, arrival_seq: 1 },
    { id: "p1", priority_tier: 0, arrival_seq: 99 },
  ];

  const next = getNextByPriorityAndFifo(items);
  assert.equal(next.id, "p1");
});

test("FIFO is respected inside same priority tier", () => {
  const items = [
    { id: "p2", priority_tier: 0, arrival_seq: 12 },
    { id: "p1", priority_tier: 0, arrival_seq: 5 },
  ];

  const sorted = [...items].sort(compareQueueItems);
  assert.deepEqual(sorted.map((x) => x.id), ["p1", "p2"]);
});

test("null is returned for empty queue", () => {
  const next = getNextByPriorityAndFifo([]);
  assert.equal(next, null);
});
