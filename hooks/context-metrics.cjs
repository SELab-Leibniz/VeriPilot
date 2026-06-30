#!/usr/bin/env node
// Best-effort Claude Code PreCompact metrics hook.
// Never blocks compaction; records token counts when the hook payload exposes them.
const fs = require("fs");
const path = require("path");
const childProcess = require("child_process");
let workspaceConfig = null;
try { workspaceConfig = require("../lib/workspace-config.js"); } catch {}

function allow() {
  process.stdout.write(JSON.stringify({ continue: true }));
  process.exit(0);
}

function readInput() {
  try { return fs.readFileSync(0, "utf8"); }
  catch { return ""; }
}

function parseJson(text) {
  try { return JSON.parse(text || "{}"); }
  catch { return {}; }
}

function findNumber(obj, seen = new Set(), prefix = "") {
  if (!obj || typeof obj !== "object" || seen.has(obj)) return null;
  seen.add(obj);
  const preferred = [
    "window_tokens",
    "windowTokens",
    "context_window_tokens",
    "contextWindowTokens",
    "context_tokens",
    "contextTokens",
    "token_count",
    "tokenCount",
    "total_tokens",
    "totalTokens"
  ];
  for (const key of preferred) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const n = Number(obj[key]);
      if (Number.isFinite(n) && n >= 0) return { value: Math.round(n), field: prefix ? `${prefix}.${key}` : key };
    }
  }
  for (const [key, value] of Object.entries(obj)) {
    if (value && typeof value === "object") {
      const found = findNumber(value, seen, prefix ? `${prefix}.${key}` : key);
      if (found) return found;
    }
  }
  return null;
}

function firstString(obj, keys) {
  for (const key of keys) {
    const value = obj && obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function resolveProjectRoot(payload) {
  return process.env.CLAUDE_PROJECT_DIR
    || firstString(payload, ["cwd", "project_dir", "projectDir"])
    || process.cwd();
}

function fallbackWorkspaceRoot(root) {
  return path.resolve(root, "VeriPilotWorkspace");
}

function resolveWorkspaceRoot(root) {
  return workspaceConfig
    ? workspaceConfig.resolveWorkspaceRoot({ claudeProjectRoot: root })
    : fallbackWorkspaceRoot(root);
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

function reqDirFromCwd(cwd, root) {
  if (!cwd) return null;
  const resolved = path.resolve(cwd);
  if (workspaceConfig && workspaceConfig.looksLikeReqDir(resolved)) return resolved;
  const workspaceRoot = resolveWorkspaceRoot(root);
  if (!fs.existsSync(workspaceRoot)) return null;
  if (!isInside(workspaceRoot, resolved)) return null;
  const rel = path.relative(workspaceRoot, resolved);
  const first = rel.split(/[\\/]/).filter(Boolean)[0];
  return first ? path.join(workspaceRoot, first) : null;
}

function resolveTarget(payload, root) {
  const envReq = process.env.VERIPILOT_REQ_DIR;
  if (envReq) return path.isAbsolute(envReq) ? envReq : path.resolve(root, envReq);
  const payloadReq = firstString(payload, ["veripilot_req_dir", "req_dir", "reqDir", "workspace_req_dir"]);
  if (payloadReq) return path.isAbsolute(payloadReq) ? payloadReq : path.resolve(root, payloadReq);
  const cwdReq = reqDirFromCwd(firstString(payload, ["cwd"]), root);
  if (cwdReq) return cwdReq;
  const workspaceRoot = resolveWorkspaceRoot(root);
  return fs.existsSync(workspaceRoot) ? workspaceRoot : null;
}

function resolveMetricsScript(root) {
  const bundled = path.join(__dirname, "..", "lib", "pilot-metrics.js");
  if (fs.existsSync(bundled)) return bundled;
  return path.join(root, "lib", "pilot-metrics.js");
}

(function main() {
  try {
    const payload = parseJson(readInput());
    const root = resolveProjectRoot(payload);
    const metrics = resolveMetricsScript(root);
    if (!fs.existsSync(metrics)) return allow();
    const target = resolveTarget(payload, root);
    if (!target) return allow();
    const found = findNumber(payload);
    const transcript = firstString(payload, ["transcript_path", "transcriptPath"]);
    const trigger = firstString(payload, ["trigger", "event", "hook_event_name", "hookEventName"]) || "precompact";
    const sessionId = firstString(payload, ["session_id", "sessionId", "conversation_id", "conversationId"]);
    const args = [
      metrics,
      "context-compression",
      target,
      "--source", "claude-precompact-hook",
      "--trigger", trigger,
      "--window-tokens", found ? String(found.value) : "unknown"
    ];
    if (found && found.field) args.push("--token-field", found.field);
    if (transcript) args.push("--transcript", transcript);
    if (sessionId) args.push("--session-id", sessionId);
    childProcess.spawnSync(process.execPath, args, { stdio: "ignore" });
  } catch {
    // Fail open. Metrics must never block context compaction.
  }
  return allow();
})();
