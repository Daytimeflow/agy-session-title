import { createRequire as _nodeRequire } from 'node:module'; const require = _nodeRequire(import.meta.url);

// src/hook.mjs
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/entry.mjs
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
function isMain(moduleUrl, entry = process.argv[1]) {
  if (!entry) return false;
  const modulePath = fileURLToPath(moduleUrl);
  try {
    return realpathSync(modulePath) === realpathSync(entry);
  } catch {
    return resolve(modulePath) === resolve(entry);
  }
}

// src/stop-input.mjs
function readStopInput(input) {
  return new Promise((resolve2) => {
    const chunks = [];
    let bytes = 0;
    const timer = setTimeout(() => done(), 35);
    function done(value) {
      clearTimeout(timer);
      input.off("data", data);
      input.off("end", end);
      input.off("error", error);
      input.destroy();
      resolve2(value);
    }
    function data(chunk) {
      bytes += chunk.length;
      if (bytes > 256 * 1024) done();
      else chunks.push(chunk);
    }
    function end() {
      try {
        done(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        done();
      }
    }
    function error() {
      done();
    }
    input.on("data", data);
    input.once("end", end);
    input.once("error", error);
  });
}

// src/hook.mjs
function smallJson(dir, name, cap) {
  try {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isFile() && info.size <= cap) return JSON.parse(readFileSync(path, "utf8"));
  } catch {
  }
}
async function onStop() {
  const { AGY_SESSION_TITLE_HOOK, PLUGIN_DATA: dir, ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN } = process.env;
  if (AGY_SESSION_TITLE_HOOK === "1" || !dir) return;
  if (ANTIGRAVITY_LS_ADDRESS && ANTIGRAVITY_CSRF_TOKEN) {
    const { spawn: spawn2 } = await import("node:child_process");
    const bridge = spawn2(process.execPath, [fileURLToPath2(new URL("./cli.mjs", import.meta.url)), "--cache-ls"], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, AGY_SESSION_TITLE_HOOK: "1" }
    });
    bridge.on("error", () => {
    });
    bridge.unref();
  }
  const settings = smallJson(dir, "settings.json", 16 * 1024);
  if (settings?.mode !== "background" || settings.enabled === false) return;
  if (settings.autoTitle === false && settings.dynamicRetitle === false && !settings.dynamicHistoryRetitle) return;
  const event = await readStopInput(process.stdin);
  const id = event?.conversationId ?? event?.conversation_id ?? event?.session_id;
  const path = event?.transcriptPath ?? event?.transcript_path;
  if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id) || event.continuationActive || event.continuation_active || event.fullyIdle === false || ["ERROR", "USER_CANCELED"].includes(String(event.terminationReason).toUpperCase())) return;
  if (typeof event.lastUserInput === "string") {
    const requests = [...event.lastUserInput.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi)];
    const text = (requests.length ? requests.map((match) => match[1]).join("\n") : event.lastUserInput).trim();
    if (!text || /^\/(?:compact|clear|reset|new|help|status|cost|context|history|model|undo|exit|quit)(?:\s|$)/i.test(text) || /^\/[A-Za-z0-9_.:-]+(?:\s+\/[A-Za-z0-9_.:-]+)*$/.test(text)) return;
  }
  const records = smallJson(dir, "state.json", 64 * 1024)?.conversations;
  const record = records && Object.hasOwn(records, id) ? records[id] : void 0;
  const allowDynamic = settings.dynamicRetitle || Boolean(record?.historical) && settings.dynamicHistoryRetitle;
  if (!record?.pending && (record?.lockedByUser || record?.generatedTitle && !allowDynamic || !record?.generatedTitle && settings.autoTitle === false && !settings.dynamicHistoryRetitle)) return;
  const input = { conversationId: id };
  if (typeof path === "string" && path.length < 4096) input.transcriptPath = path;
  if (typeof event.lastUserInput === "string") input.lastUserInput = event.lastUserInput;
  const { spawn } = await import("node:child_process");
  const worker = spawn(process.execPath, [fileURLToPath2(new URL("./worker.mjs", import.meta.url))], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    env: { ...process.env, AGY_SESSION_TITLE_HOOK: "1" }
  });
  worker.on("error", () => {
  });
  worker.stdin.on("error", () => {
  });
  worker.stdin.end(JSON.stringify(input));
  worker.unref();
}
async function onPre() {
  const { AGY_SESSION_TITLE_HOOK, PLUGIN_DATA, ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN } = process.env;
  if (AGY_SESSION_TITLE_HOOK === "1" || !PLUGIN_DATA || ANTIGRAVITY_LS_ADDRESS && ANTIGRAVITY_CSRF_TOKEN) return;
  if (smallJson(PLUGIN_DATA, "settings.json", 16 * 1024)?.enabled === false) return;
  const { preInvocation } = await import(new URL("./cli.mjs", import.meta.url));
  return preInvocation(PLUGIN_DATA);
}
if (isMain(import.meta.url)) {
  let result;
  try {
    if (process.argv[2] === "--pre") result = await onPre();
    else await onStop();
  } catch {
  }
  process.stdout.write(JSON.stringify(result ?? {}) + "\n");
}
