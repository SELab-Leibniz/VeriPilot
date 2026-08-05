#!/usr/bin/env node
// pilot-metrics.js - append runtime metrics for VeriPilot runs.
// Exit 0 = metric recorded or stats printed, 1 = invalid input/write failure.
const fs = require("fs");
const path = require("path");
const workspaceConfig = require("./workspace-config.js");
const pilotProtocol = require("./pilot-protocol.js");
const safeArtifacts = require("./safe-artifacts.js");

const EVENT_SCHEMA = "veripilot.runtime_metric.v1";
const SUMMARY_SCHEMA = "veripilot.runtime_metrics_summary.v1";
const UNKNOWN = "unknown";

const HELP = `pilot-metrics.js - VeriPilot runtime metrics helper
  node lib/pilot-metrics.js build <req-dir> --milestone M1 --stage build.ps1 --duration-ms <n> [--compile-duration-ms <n>] [--exit-code <n>] [--project <path>]
  node lib/pilot-metrics.js context-compression <req-dir|workspace-dir> [--window-tokens <n|unknown>] [--source <source>] [--trigger <trigger>] [--session-id <id>]
  node lib/pilot-metrics.js stats <req-dir|workspace-dir> [--json]

Metrics are append-only. Per-request metrics are written to
<req-dir>/artifacts/runtime-metrics.jsonl; stats are computed from that log
without mutating authoritative workflow state. Workspace-level context compression events are written to
<workspace-dir>/runtime-metrics.jsonl when no active req-dir is known.`;

function now() { return new Date().toISOString(); }
function arg(rest, name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] && !String(rest[i + 1]).startsWith("--") ? rest[i + 1] : fallback;
}
function hasFlag(rest, name) { return rest.includes(name); }
function asInt(value, fallback = null) {
  if (value === null || value === undefined || value === "" || value === UNKNOWN) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}
function normalizeMilestone(value) {
  const result = pilotProtocol.validateTraceMilestone(value || "M1");
  if (!result.ok) throw new Error(result.reason);
  return result.milestone;
}
function looksLikeReqDir(target) {
  return workspaceConfig.looksLikeReqDir(target);
}
function metricFile(target, options = {}) {
  const ensure = options.ensure !== false;
  const resolved = path.resolve(target);
  if (looksLikeReqDir(resolved)) {
    const requestedArtifacts = path.join(resolved, "artifacts");
    if (!ensure && !fs.existsSync(requestedArtifacts)) return path.join(requestedArtifacts, "runtime-metrics.jsonl");
    const dir = safeArtifacts.root(resolved);
    return path.join(dir, "runtime-metrics.jsonl");
  }
  if (ensure) fs.mkdirSync(resolved, { recursive: true });
  if (!ensure && !fs.existsSync(resolved)) return path.join(resolved, "runtime-metrics.jsonl");
  return path.join(safeArtifacts.requestRoot(resolved), "runtime-metrics.jsonl");
}
function appendMetric(target, metric) {
  const record = {
    schema_version: EVENT_SCHEMA,
    generated_at: now(),
    ...metric
  };
  safeArtifacts.appendFileVerified(metricFile(target, { ensure: true }), JSON.stringify(record) + "\n", "runtime metrics append target");
  return record;
}
function summaryBase() {
  return {
    schema_version: SUMMARY_SCHEMA,
    build: {
      count: 0,
      total_duration_ms: 0,
      total_compile_duration_ms: 0,
      last_duration_ms: null,
      last_compile_duration_ms: null,
      last_exit_code: null,
      last_stage: null,
      by_stage: {}
    },
    context_compression: {
      count: 0,
      known_window_token_count: 0,
      unknown_window_token_count: 0,
      last_window_tokens: null,
      last_window_tokens_status: null,
      max_window_tokens: null,
      last_source: null,
      last_trigger: null,
      last_session_id: null
    }
  };
}
function readMetrics(target) {
  const file = metricFile(target, { ensure: false });
  let loaded;
  try { loaded = safeArtifacts.readRegularFileIfExists(file, "runtime metrics log"); }
  catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
  if (!loaded.exists) return [];
  return loaded.text.split(/\r?\n/).map((line, index) => ({ line, index }))
    .filter(item => item.line.trim()).map(item => {
      let record;
      try { record = JSON.parse(item.line); }
      catch { throw new Error(`runtime metrics line ${item.index + 1} is invalid JSON`); }
      if (!record || typeof record !== "object" || Array.isArray(record)
          || record.schema_version !== EVENT_SCHEMA) {
        throw new Error(`runtime metrics line ${item.index + 1} is not a ${EVENT_SCHEMA} object`);
      }
      return record;
    });
}
function computeStats(records) {
  const out = summaryBase();
  for (const r of records) {
    if (r.type === "build") {
      const dur = asInt(r.duration_ms, 0);
      const compile = asInt(r.compile_duration_ms, 0);
      out.build.count += 1;
      out.build.total_duration_ms += dur;
      out.build.total_compile_duration_ms += compile;
      out.build.last_duration_ms = dur;
      out.build.last_compile_duration_ms = compile;
      out.build.last_exit_code = r.exit_code ?? null;
      out.build.last_stage = r.stage || null;
      const key = r.stage || "unknown";
      const stage = out.build.by_stage[key] || { count: 0, total_duration_ms: 0, total_compile_duration_ms: 0, last_exit_code: null };
      stage.count += 1;
      stage.total_duration_ms += dur;
      stage.total_compile_duration_ms += compile;
      stage.last_exit_code = r.exit_code ?? null;
      out.build.by_stage[key] = stage;
    }
    if (r.type === "context_compression") {
      const tokens = asInt(r.window_tokens, null);
      out.context_compression.count += 1;
      if (tokens === null) {
        out.context_compression.unknown_window_token_count += 1;
        out.context_compression.last_window_tokens = UNKNOWN;
        out.context_compression.last_window_tokens_status = UNKNOWN;
      } else {
        out.context_compression.known_window_token_count += 1;
        out.context_compression.last_window_tokens = tokens;
        out.context_compression.last_window_tokens_status = "known";
        out.context_compression.max_window_tokens = Math.max(out.context_compression.max_window_tokens || 0, tokens);
      }
      out.context_compression.last_source = r.source || null;
      out.context_compression.last_trigger = r.trigger || null;
      out.context_compression.last_session_id = r.session_id || null;
    }
  }
  return out;
}
function printStats(target, json) {
  const file = metricFile(target, { ensure: false });
  const records = readMetrics(target);
  const stats = computeStats(records);
  stats.metric_file = file;
  stats.record_count = records.length;
  if (json) {
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  console.log("VeriPilot Runtime Metrics");
  console.log(`- metric_file: ${stats.metric_file}`);
  console.log(`- records: ${stats.record_count}`);
  console.log(`- build_count: ${stats.build.count}`);
  console.log(`- build_total_duration_ms: ${stats.build.total_duration_ms}`);
  console.log(`- build_total_compile_duration_ms: ${stats.build.total_compile_duration_ms}`);
  console.log(`- context_compression_count: ${stats.context_compression.count}`);
  console.log(`- context_compression_last_window_tokens: ${stats.context_compression.last_window_tokens ?? "none"}`);
}

function runCli() {
  const [,, cmd, target, ...rest] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  if (!target) {
    console.error("pilot-metrics.js error: <req-dir|workspace-dir> required");
    process.exit(1);
  }
  try {
    if (cmd === "build") {
      const record = appendMetric(target, {
        type: "build",
        milestone: normalizeMilestone(arg(rest, "--milestone", "M1")),
        stage: arg(rest, "--stage", "build"),
        project: arg(rest, "--project", null),
        mode: arg(rest, "--mode", null),
        artifact: arg(rest, "--artifact", null),
        artifact_count: asInt(arg(rest, "--artifact-count"), null),
        duration_ms: asInt(arg(rest, "--duration-ms"), 0),
        compile_duration_ms: asInt(arg(rest, "--compile-duration-ms"), 0),
        exit_code: asInt(arg(rest, "--exit-code"), null)
      });
      console.log(`pilot-metrics: recorded build ${record.stage} duration_ms=${record.duration_ms}`);
      return;
    }
    if (cmd === "context-compression") {
      const rawTokens = arg(rest, "--window-tokens", UNKNOWN);
      const tokens = asInt(rawTokens, null);
      const record = appendMetric(target, {
        type: "context_compression",
        milestone: normalizeMilestone(arg(rest, "--milestone", "GATE-IR")),
        source: arg(rest, "--source", "unknown"),
        trigger: arg(rest, "--trigger", "unknown"),
        session_id: arg(rest, "--session-id", null),
        transcript_path: arg(rest, "--transcript", null),
        window_tokens: tokens === null ? UNKNOWN : tokens,
        window_tokens_status: tokens === null ? UNKNOWN : "known",
        token_field: arg(rest, "--token-field", null)
      });
      console.log(`pilot-metrics: recorded context_compression window_tokens=${record.window_tokens}`);
      return;
    }
    if (cmd === "stats") {
      printStats(target, hasFlag(rest, "--json"));
      return;
    }
    throw new Error(`unknown command: ${cmd}`);
  } catch (e) {
    console.error("pilot-metrics.js error:", e.message);
    process.exit(1);
  }
}

module.exports = {
  appendMetric,
  computeStats,
  metricFile,
  readMetrics,
  looksLikeReqDir
};

if (require.main === module) runCli();
