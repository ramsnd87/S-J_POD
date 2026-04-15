const { Pool } = require("pg");
const { config } = require("../config");
const memDb = require("./memory");

let useMemory = false;
let pool = null;

// Try to create a PostgreSQL pool. If the connection fails on first use,
// we transparently switch to the in-memory adapter so the server still runs.
try {
  pool = new Pool({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 3000,
  });
} catch (_err) {
  useMemory = true;
  console.log("[db] PostgreSQL pool creation failed — using in-memory storage.");
}

let connectionTested = false;

async function ensureConnection() {
  if (connectionTested || useMemory) return;
  connectionTested = true;

  try {
    const client = await pool.connect();
    // Quick check that our tables exist
    await client.query("SELECT 1 FROM messages LIMIT 0");
    client.release();
  } catch (err) {
    useMemory = true;
    const reason = err.code === "ECONNREFUSED"
      ? "PostgreSQL is not running"
      : err.message.includes("does not exist")
        ? "Database tables not created (run migrations)"
        : err.message;
    console.log(`[db] ${reason} — switching to in-memory storage.`);
    console.log("[db] Data will NOT persist after restart. Set up PostgreSQL for persistence.");
  }
}

async function query(text, params = []) {
  await ensureConnection();
  if (useMemory) return memDb.query(text, params);
  return pool.query(text, params);
}

async function withTransaction(fn) {
  await ensureConnection();
  if (useMemory) return memDb.withTransaction(fn);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function isMemoryMode() {
  return useMemory;
}

module.exports = { pool, query, withTransaction, isMemoryMode };
