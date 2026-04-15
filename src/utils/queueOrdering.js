function compareQueueItems(a, b) {
  if (a.priority_tier !== b.priority_tier) {
    return a.priority_tier - b.priority_tier;
  }
  return a.arrival_seq - b.arrival_seq;
}

function getNextByPriorityAndFifo(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }
  const sorted = [...items].sort(compareQueueItems);
  return sorted[0];
}

module.exports = {
  compareQueueItems,
  getNextByPriorityAndFifo,
};
