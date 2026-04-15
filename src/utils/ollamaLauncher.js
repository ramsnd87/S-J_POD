const { spawn } = require("child_process");
const path = require("path");

const OLLAMA_EXE = path.join(
  process.env.LOCALAPPDATA || "C:\\Users\\merin_fontvza\\AppData\\Local",
  "Ollama",
  "ollama.exe"
);
const OLLAMA_HEALTH_URL = "http://127.0.0.1:11434";
const CHECK_TIMEOUT_MS = 2000;

async function isOllamaRunning() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    const res = await fetch(OLLAMA_HEALTH_URL, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok || res.status < 500;
  } catch {
    return false;
  }
}

async function ensureOllamaRunning() {
  const already = await isOllamaRunning();
  if (already) {
    console.log("  ✓ Ollama: already running");
    return;
  }

  try {
    const child = spawn(OLLAMA_EXE, ["serve"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    console.log(`  ✓ Ollama: started (pid ${child.pid})`);

    // Give it a moment to bind its port before the first AI call
    await new Promise((resolve) => setTimeout(resolve, 1500));
  } catch (err) {
    console.warn(`  ⚠ Ollama: could not start — ${err.message}`);
    console.warn("    → Start Ollama manually with start-ollama.cmd if SAM needs AI replies");
  }
}

module.exports = { ensureOllamaRunning, isOllamaRunning };
