/**
 * userViolationTracker.js
 *
 * In-memory tracking of per-user TOS violations.
 * First violation  → 'warn'
 * Second violation → 'timeout' (10 minutes)
 * Third+ violation → 'ban'
 *
 * Counts reset on stream end (call resetAll()) or after VIOLATION_TTL_MS of inactivity.
 */

const VIOLATION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

/** @type {Map<string, { count: number, lastAt: number, reasons: string[] }>} */
const violations = new Map();

/**
 * Record a violation for a user and return the action to take.
 * @param {string} username
 * @param {string} reason  - human-readable reason for the violation
 * @returns {{ count: number, action: 'warn' | 'timeout' | 'ban' }}
 */
function recordViolation(username, reason) {
  const key = String(username || "").trim().toLowerCase();
  if (!key) return { count: 0, action: "warn" };

  const now = Date.now();
  const existing = violations.get(key);

  // Expire old record if user has been clean long enough
  const record =
    existing && now - existing.lastAt < VIOLATION_TTL_MS
      ? existing
      : { count: 0, lastAt: now, reasons: [] };

  record.count += 1;
  record.lastAt = now;
  record.reasons.push(String(reason || "TOS violation"));
  violations.set(key, record);

  let action;
  if (record.count === 1) action = "warn";
  else if (record.count === 2) action = "timeout";
  else action = "ban";

  return { count: record.count, action };
}

/** Return current record for a user (or null). */
function getRecord(username) {
  const key = String(username || "").trim().toLowerCase();
  return violations.get(key) || null;
}

/** Reset all violation counts (call at stream end). */
function resetAll() {
  violations.clear();
}

/** Reset a single user's violation count (operator pardon). */
function resetUser(username) {
  const key = String(username || "").trim().toLowerCase();
  violations.delete(key);
}

module.exports = { recordViolation, getRecord, resetAll, resetUser };
