/**
 * Settings Service — versioned configuration with undo/redo.
 *
 * Every settings change creates a new revision. The active revision
 * is the one currently in use. Undo activates the previous revision,
 * redo activates the next one.
 */

const { query, withTransaction } = require("../db");

// In-memory cache for current settings (initialized on first load)
let currentRevision = null;
let revisionHistory = []; // ordered by revision_no ASC

const DEFAULT_SETTINGS = {
  autoReply: true,
  readAloud: true,
  toneWitty: 7,
  toneFlirtCap: 3,
  toneStrictness: 5,
  voicePace: "normal",
  voiceStyle: "default",
  paidFirst: true,
  maxResponseLength: 420,
};

async function ensureLoaded() {
  if (currentRevision !== null) return;

  try {
    const result = await query(
      `SELECT * FROM settings_revisions WHERE is_active = true LIMIT 1`,
      []
    );

    if (result.rows.length > 0) {
      const row = result.rows[0];
      currentRevision = {
        id: row.id,
        revisionNo: row.revision_no,
        settings: typeof row.settings_json === "string" ? JSON.parse(row.settings_json) : row.settings_json,
        changedBy: row.changed_by,
        createdAt: row.created_at,
      };
    }

    const allResult = await query(
      `SELECT * FROM settings_revisions ORDER BY revision_no ASC LIMIT 100`,
      []
    );
    revisionHistory = allResult.rows.map((r) => ({
      id: r.id,
      revisionNo: r.revision_no,
      settings: typeof r.settings_json === "string" ? JSON.parse(r.settings_json) : r.settings_json,
      changedBy: r.changed_by,
      createdAt: r.created_at,
      isActive: r.is_active,
    }));
  } catch {
    // Tables may not exist yet
  }

  // If no revision exists, create the default
  if (!currentRevision) {
    await createRevision(DEFAULT_SETTINGS, "system");
  }
}

/**
 * Get the current active settings.
 */
async function getActive() {
  await ensureLoaded();
  return {
    settings: currentRevision?.settings || DEFAULT_SETTINGS,
    revisionNo: currentRevision?.revisionNo || 0,
    changedBy: currentRevision?.changedBy || "system",
    createdAt: currentRevision?.createdAt || new Date().toISOString(),
  };
}

/**
 * Get the full revision history.
 */
async function getHistory() {
  await ensureLoaded();
  return revisionHistory;
}

/**
 * Create a new settings revision and activate it.
 */
async function createRevision(settings, changedBy = "operator") {
  const nextRevNo = revisionHistory.length > 0
    ? Math.max(...revisionHistory.map((r) => r.revisionNo)) + 1
    : 1;

  const settingsJson = JSON.stringify(settings);

  // Deactivate all existing revisions
  for (const rev of revisionHistory) {
    if (rev.isActive) {
      await query(
        `UPDATE settings_revisions SET is_active = false WHERE id = $1`,
        [rev.id]
      ).catch(() => {});
      rev.isActive = false;
    }
  }

  const result = await query(
    `INSERT INTO settings_revisions (revision_no, settings_json, changed_by, is_active)
     VALUES ($1, $2, $3, true)
     RETURNING id, revision_no, settings_json, changed_by, created_at, is_active`,
    [nextRevNo, settingsJson, changedBy]
  );

  const row = result.rows[0];
  const newRev = {
    id: row.id,
    revisionNo: row.revision_no,
    settings: settings,
    changedBy: row.changed_by,
    createdAt: row.created_at,
    isActive: true,
  };

  revisionHistory.push(newRev);
  currentRevision = newRev;

  return newRev;
}

/**
 * Undo — activate the revision before the current one.
 */
async function undo() {
  await ensureLoaded();

  const currentIdx = revisionHistory.findIndex((r) => r.isActive);
  if (currentIdx <= 0) {
    return { success: false, error: "Nothing to undo" };
  }

  const prev = revisionHistory[currentIdx - 1];
  return activateRevision(prev, currentIdx);
}

/**
 * Redo — activate the revision after the current one.
 */
async function redo() {
  await ensureLoaded();

  const currentIdx = revisionHistory.findIndex((r) => r.isActive);
  if (currentIdx < 0 || currentIdx >= revisionHistory.length - 1) {
    return { success: false, error: "Nothing to redo" };
  }

  const next = revisionHistory[currentIdx + 1];
  return activateRevision(next, currentIdx);
}

async function activateRevision(targetRev, currentIdx) {
  // Deactivate current
  const current = revisionHistory[currentIdx];
  if (current) {
    await query(
      `UPDATE settings_revisions SET is_active = false WHERE id = $1`,
      [current.id]
    ).catch(() => {});
    current.isActive = false;
  }

  // Activate target
  await query(
    `UPDATE settings_revisions SET is_active = true WHERE id = $1`,
    [targetRev.id]
  ).catch(() => {});
  targetRev.isActive = true;

  currentRevision = targetRev;

  return {
    success: true,
    settings: targetRev.settings,
    revisionNo: targetRev.revisionNo,
    changedBy: targetRev.changedBy,
  };
}

function _resetCache() {
  currentRevision = null;
  revisionHistory = [];
}

module.exports = {
  getActive,
  getHistory,
  createRevision,
  undo,
  redo,
  _resetCache,
};
