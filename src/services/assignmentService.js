/**
 * Assignment Service — manages which users SAM should prioritize,
 * allow, or mute.
 *
 * Types: PRIORITY (always respond first), ALLOW (normal), MUTE (ignore)
 */

const { query } = require("../db");

/**
 * List all active assignments for a channel.
 */
async function list(channelId) {
  const result = await query(
    `SELECT * FROM user_assignments WHERE channel_id = $1 AND active = true ORDER BY username ASC`,
    [channelId]
  );
  return result.rows;
}

/**
 * Create or update a user assignment.
 */
async function upsert({ channelId, userId, username, assignmentType, notes }) {
  const type = String(assignmentType || "ALLOW").toUpperCase();
  if (!["PRIORITY", "ALLOW", "MUTE"].includes(type)) {
    throw new Error(`Invalid assignment_type: ${type}. Must be PRIORITY, ALLOW, or MUTE.`);
  }

  // Check if assignment already exists for this user+channel
  const existing = await query(
    `SELECT * FROM user_assignments WHERE channel_id = $1 AND username = $2 AND active = true`,
    [channelId, username]
  );

  if (existing.rows.length > 0) {
    // Update existing
    const result = await query(
      `UPDATE user_assignments
       SET assignment_type = $1, notes = $2, user_id = $3
       WHERE id = $4
       RETURNING *`,
      [type, notes || null, userId || existing.rows[0].user_id, existing.rows[0].id]
    );
    return result.rows[0];
  }

  // Create new
  const result = await query(
    `INSERT INTO user_assignments (channel_id, user_id, username, assignment_type, notes, active)
     VALUES ($1, $2, $3, $4, $5, true)
     RETURNING *`,
    [channelId, userId || username, username, type, notes || null]
  );
  return result.rows[0];
}

/**
 * Remove (deactivate) an assignment.
 */
async function remove(assignmentId) {
  const result = await query(
    `UPDATE user_assignments SET active = false WHERE id = $1 RETURNING *`,
    [assignmentId, "ALLOW", null, false]
  );
  return result.rows[0] || null;
}

module.exports = { list, upsert, remove };
