/**
 * Trace ID — lightweight request tracing for observability.
 * Generates a unique ID per pipeline run and attaches it to all log events.
 */

const crypto = require("crypto");

function generate() {
  return `trace-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}

module.exports = { generate };
