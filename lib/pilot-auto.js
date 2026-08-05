#!/usr/bin/env node
// pilot-auto.js - VeriPilot auto-run and milestone QA budget helper.
// Exit 0 = action completed, 1 = invalid input/write failure.
const fs = require("fs");
const path = require("path");
const workspaceConfig = require("./workspace-config.js");
const pilotProtocol = require("./pilot-protocol.js");
const safeArtifacts = require("./safe-artifacts.js");

const DEFAULT_ACCEPTANCE_LIMIT = 3;
const STATE_KEY = "veripilot_auto";
const LEGACY_STATE_KEY = "auto";
const LOOP_NAMES = [
  "IR_generation_loop",
  "plan_loop",
  "selection_loop",
  "contract_loop",
  "build_loop",
  "qa_loop"
];

const HELP = `pilot-auto.js - VeriPilot auto-run helper
  node lib/pilot-auto.js config --workspace <workspace-dir> --acceptance-limit <k>
  node lib/pilot-auto.js start <req-dir> [--limit <k>] [--loops <loop,...>] [--run-id <id>] [--current-loop <loop>]
  node lib/pilot-auto.js stop <req-dir> --reason <reason> [--milestone M1] [--loop <loop>]
  node lib/pilot-auto.js status <req-dir> [--milestone M1] [--json]

Auto mode is a finite VeriPilot auto run, not a Claude session. Each milestone
tracks total QA attempts and the current auto run's attempts separately.
Default acceptance limit is 3 unless configured or overridden on start.`;

function now() { return new Date().toISOString(); }
function compactTime() { return now().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "Z"); }
function statePath(reqDir) { return path.join(reqDir, "pilot-state.json"); }
function artifactDir(reqDir) { return path.join(reqDir, "artifacts"); }
function eventPath(reqDir) { return path.join(artifactDir(reqDir), "veripilot-auto-events.jsonl"); }
function configPath(workspaceDir) { return path.join(workspaceDir, "veripilot-auto-config.json"); }
function pilotUserOptions(reqDir, feedbackText, backLoop) {
  return pilotProtocol.formatUserOptions({ feedbackText, backLoop });
}
function safeMilestone(milestone) {
  return String(milestone || "M1").toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}
function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch { return fallback; }
}
function writeAtomic(file, text) {
  safeArtifacts.writeFileAtomic(file, text);
}
function writeJsonAtomic(file, obj, expectedSnapshot = undefined, label = "JSON state") {
  obj.updated_at = now();
  const text = JSON.stringify(obj, null, 2);
  if (expectedSnapshot === undefined) writeAtomic(file, text);
  else safeArtifacts.writeFileAtomicIfUnchanged(file, text, expectedSnapshot, label);
}
function ensureArtifacts(reqDir) {
  safeArtifacts.root(reqDir);
}
function appendEvent(reqDir, event) {
  ensureArtifacts(reqDir);
  const record = {
    schema_version: "veripilot.auto_event.v1",
    generated_at: now(),
    ...event
  };
  safeArtifacts.appendRoot(reqDir, "veripilot-auto-events.jsonl", JSON.stringify(record) + "\n");
}
function positiveInt(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
function normalizeRunId(value) {
  const runId = String(value || "").trim();
  if (!runId || runId.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) {
    throw new Error("--run-id must use 1-128 safe letters, digits, dots, underscores, or hyphens");
  }
  return runId;
}
function workspaceForReq(reqDir) {
  return workspaceConfig.workspaceForReq(reqDir);
}
function readGlobalConfig(reqDirOrWorkspace) {
  const target = reqDirOrWorkspace || workspaceConfig.resolveWorkspaceRoot();
  const direct = configPath(target);
  const parent = configPath(workspaceForReq(target));
  return readJsonFile(direct, readJsonFile(parent, {}));
}
function legacyRun(auto) {
  if (!auto) return null;
  return {
    schema_version: "veripilot.auto_run.v1",
    status: auto.status || "ended",
    run_id: auto.run_id || auto.session_id || `vpa-${compactTime()}`,
    started_at: auto.started_at || null,
    ended_at: auto.ended_at || null,
    started_loop: auto.started_loop || null,
    current_loop: auto.current_loop || null,
    acceptance_limit_default: positiveInt(auto.acceptance_limit_default, DEFAULT_ACCEPTANCE_LIMIT),
    loop_policy: auto.loop_policy || loopPolicyFromOptions(),
    end_reason: auto.end_reason || null,
    end_milestone: auto.end_milestone || null
  };
}
function normalizeState(state) {
  const st = state || {};
  if (!st[STATE_KEY] && st[LEGACY_STATE_KEY]) st[STATE_KEY] = legacyRun(st[LEGACY_STATE_KEY]);
  if (st[STATE_KEY]) st[STATE_KEY] = legacyRun(st[STATE_KEY]);
  delete st[LEGACY_STATE_KEY];
  return st;
}
function readStateSnapshot(reqDir) {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "pilot-state.json",
    "authoritative pilot state"
  );
  return { loaded, state: normalizeState(loaded.exists ? loaded.value : {}) };
}
function readState(reqDir) {
  return readStateSnapshot(reqDir).state;
}
function writeState(reqDir, state, expectedSnapshot = undefined) {
  // Revalidate at the write boundary because this function is also called by
  // other workflow modules that may not have used readState().
  if (expectedSnapshot === undefined) {
    safeArtifacts.readRequestRootJsonObjectIfExists(
      reqDir,
      "pilot-state.json",
      "authoritative pilot state"
    );
  }
  writeJsonAtomic(statePath(reqDir), normalizeState(state), expectedSnapshot, "authoritative pilot state");
}
function currentRun(state) {
  return normalizeState(state)[STATE_KEY] || null;
}
function defaultLimit(reqDir, state = {}) {
  const st = normalizeState(state);
  const auto = currentRun(st);
  const envLimit = positiveInt(process.env.VERIPILOT_AUTO_ACCEPTANCE_LIMIT);
  const cfg = readGlobalConfig(reqDir);
  return positiveInt(
    st.veripilot_auto_acceptance_limit_default
      || st.auto_acceptance_limit_default
      || (auto && auto.acceptance_limit_default)
      || cfg.acceptance_limit
      || envLimit,
    DEFAULT_ACCEPTANCE_LIMIT
  );
}
function loopPolicyFromOptions(options = {}) {
  const loops = options.loops && options.loops.length ? options.loops : LOOP_NAMES;
  const policy = {};
  for (const loop of LOOP_NAMES) policy[loop] = loops.includes(loop);
  for (const loop of options.disableLoops || []) if (loop in policy) policy[loop] = false;
  for (const loop of options.enableLoops || []) if (loop in policy) policy[loop] = true;
  return policy;
}
function isRunning(state) {
  const auto = currentRun(state);
  return Boolean(auto && auto.status === "running");
}
function autoLoopEnabled(state, loop) {
  if (!isRunning(state)) return false;
  const policy = currentRun(state).loop_policy || {};
  return policy[loop] !== false;
}
function ensureMilestoneAcceptance(state, milestone) {
  const st = normalizeState(state);
  st.milestones = st.milestones || {};
  st.milestones[milestone] = st.milestones[milestone] || { status: "pending" };
  const ms = st.milestones[milestone];
  ms.acceptance = ms.acceptance || {};
  const a = ms.acceptance;
  if (!a.current_auto_run_id && a.current_auto_session_id) a.current_auto_run_id = a.current_auto_session_id;
  delete a.current_auto_session_id;
  a.total_attempts = a.total_attempts || 0;
  a.total_auto_attempts = a.total_auto_attempts || 0;
  a.current_auto_run_id = a.current_auto_run_id || null;
  a.current_auto_attempts = a.current_auto_attempts || 0;
  a.current_auto_limit = a.current_auto_limit || null;
  a.last_decision = a.last_decision || null;
  a.last_attempt_at = a.last_attempt_at || null;
  return a;
}
function startRun(reqDir, state, options = {}) {
  const st = normalizeState(state);
  const active = currentRun(st);
  if (active && active.status === "running") {
    throw new Error(`auto run ${active.run_id || "unknown"} is already running; stop it before starting another run`);
  }
  const limit = positiveInt(options.limit, defaultLimit(reqDir, st));
  const runId = normalizeRunId(options.runId || options.sessionId || `vpa-${compactTime()}`);
  const loop = options.currentLoop || st.current_loop || "plan_loop";
  st[STATE_KEY] = {
    schema_version: "veripilot.auto_run.v1",
    status: "running",
    run_id: runId,
    started_at: now(),
    ended_at: null,
    started_loop: loop,
    current_loop: loop,
    acceptance_limit_default: limit,
    loop_policy: loopPolicyFromOptions(options),
    end_reason: null,
    end_milestone: null
  };
  st.veripilot_auto_acceptance_limit_default = limit;
  st.auto_mode = true;
  st.mode = "auto";
  appendEvent(reqDir, {
    event: "veripilot_auto_run_start",
    veripilot_auto_run_id: runId,
    started_at: st[STATE_KEY].started_at,
    loop,
    acceptance_limit: limit,
    loop_policy: st[STATE_KEY].loop_policy
  });
  return st[STATE_KEY];
}
function ensureRunForRequest(reqDir, state, options = {}) {
  const st = normalizeState(state);
  if (isRunning(st)) return currentRun(st);
  const existing = currentRun(st);
  if (existing && existing.status === "ended") return null;
  if (!options.autoRequested) return null;
  return startRun(reqDir, st, {
    limit: options.limit,
    currentLoop: options.loop || st.current_loop || "qa_loop"
  });
}
function stopRun(reqDir, state, options = {}) {
  const st = normalizeState(state);
  const auto = currentRun(st);
  if (!auto) return null;
  auto.status = "ended";
  auto.ended_at = now();
  auto.current_loop = options.loop || auto.current_loop || st.current_loop || null;
  auto.end_reason = options.reason || "manual_stop";
  auto.end_milestone = options.milestone || auto.end_milestone || null;
  st.auto_mode = false;
  if (st.mode === "auto") st.mode = "manual";
  appendEvent(reqDir, {
    event: "veripilot_auto_run_stop",
    veripilot_auto_run_id: auto.run_id || null,
    ended_at: auto.ended_at,
    loop: auto.current_loop,
    milestone: auto.end_milestone,
    reason: auto.end_reason
  });
  return auto;
}
function prepareAcceptanceAttempt(reqDir, state, options = {}) {
  const st = normalizeState(state);
  const milestone = safeMilestone(options.milestone || st.current_milestone || "M1");
  const loop = options.loop || "qa_loop";
  const auto = ensureRunForRequest(reqDir, st, {
    autoRequested: options.autoRequested,
    limit: options.limit,
    loop
  });
  const acceptance = ensureMilestoneAcceptance(st, milestone);
  const active = Boolean(auto && auto.status === "running");
  if (active) auto.current_loop = loop;

  if (active && !autoLoopEnabled(st, loop)) {
    const runId = auto.run_id;
    stopRun(reqDir, st, { reason: "auto_loop_disabled", milestone, loop });
    appendEvent(reqDir, {
      event: "milestone_acceptance_blocked",
      milestone,
      loop,
      veripilot_auto_run_id: runId,
      mode: "manual",
      reason: "auto_loop_disabled"
    });
    return { allowed: true, autoActive: false, milestone, loop, acceptance };
  }

  if (active) {
    const limit = positiveInt(auto.acceptance_limit_default, DEFAULT_ACCEPTANCE_LIMIT);
    if (acceptance.current_auto_run_id !== auto.run_id) {
      acceptance.current_auto_run_id = auto.run_id;
      acceptance.current_auto_attempts = 0;
      acceptance.current_auto_limit = limit;
    }
    if ((acceptance.current_auto_attempts || 0) >= limit) {
      const runId = auto.run_id;
      stopRun(reqDir, st, { reason: "auto_acceptance_limit_reached", milestone, loop });
      appendEvent(reqDir, {
        event: "milestone_acceptance_blocked",
        milestone,
        loop,
        veripilot_auto_run_id: runId,
        mode: "auto",
        attempt_total: acceptance.total_attempts || 0,
        attempt_auto_total: acceptance.total_auto_attempts || 0,
        attempt_in_run: acceptance.current_auto_attempts || 0,
        attempt_limit: limit,
        reason: "auto_acceptance_limit_reached"
      });
      return { allowed: false, autoActive: true, milestone, loop, acceptance, auto, limit };
    }
    return { allowed: true, autoActive: true, milestone, loop, acceptance, auto, limit };
  }

  return { allowed: true, autoActive: false, milestone, loop, acceptance };
}
function recordAcceptanceAttempt(reqDir, state, options = {}) {
  const st = normalizeState(state);
  const milestone = safeMilestone(options.milestone || st.current_milestone || "M1");
  const loop = options.loop || "qa_loop";
  const acceptance = ensureMilestoneAcceptance(st, milestone);
  const auto = isRunning(st) ? currentRun(st) : null;
  const autoActive = Boolean(options.autoActive && auto);
  const limit = autoActive ? positiveInt(auto.acceptance_limit_default, DEFAULT_ACCEPTANCE_LIMIT) : null;

  acceptance.total_attempts = (acceptance.total_attempts || 0) + 1;
  if (autoActive) {
    if (acceptance.current_auto_run_id !== auto.run_id) {
      acceptance.current_auto_run_id = auto.run_id;
      acceptance.current_auto_attempts = 0;
      acceptance.current_auto_limit = limit;
    }
    acceptance.total_auto_attempts = (acceptance.total_auto_attempts || 0) + 1;
    acceptance.current_auto_attempts = (acceptance.current_auto_attempts || 0) + 1;
    acceptance.current_auto_limit = limit;
  }
  acceptance.last_decision = options.decision || "unknown";
  acceptance.last_attempt_at = now();

  let autoEnded = false;
  let endReason = null;
  const decision = String(options.decision || "");
  if (autoActive && decision === "awaiting_human") {
    endReason = "awaiting_human";
  } else if (autoActive && !["accepted", "visual_deferred"].includes(decision)
      && (acceptance.current_auto_attempts || 0) >= limit) {
    endReason = "auto_acceptance_limit_reached";
  }

  appendEvent(reqDir, {
    event: "milestone_acceptance_attempt",
    milestone,
    loop,
    veripilot_auto_run_id: autoActive ? acceptance.current_auto_run_id : null,
    mode: autoActive ? "auto" : "manual",
    attempt_total: acceptance.total_attempts,
    attempt_auto_total: acceptance.total_auto_attempts || 0,
    attempt_in_run: autoActive ? acceptance.current_auto_attempts : null,
    attempt_limit: autoActive ? limit : null,
    decision,
    qa_report: options.qaReport || "qa-report.md",
    auto_ended: Boolean(endReason),
    end_reason: endReason
  });

  if (endReason) {
    stopRun(reqDir, st, { reason: endReason, milestone, loop });
    autoEnded = true;
  }

  return { acceptance, autoEnded, endReason };
}
function blockedReport(reqDir, state, attempt) {
  const milestone = attempt.milestone;
  const acceptance = attempt.acceptance || ensureMilestoneAcceptance(state, milestone);
  const lines = [
    "# QA Report",
    "",
    `Milestone: ${milestone}`,
    "Decision: awaiting_human",
    `Generated At: ${now()}`,
    "",
    "## Auto Mode",
    "- status: ended",
    "- end_reason: auto_acceptance_limit_reached",
    `- current_auto_run_id: ${acceptance.current_auto_run_id || "none"}`,
    `- current_auto_attempts: ${acceptance.current_auto_attempts || 0}`,
    `- current_auto_limit: ${acceptance.current_auto_limit || attempt.limit || DEFAULT_ACCEPTANCE_LIMIT}`,
    `- total_attempts: ${acceptance.total_attempts || 0}`,
    "",
    "## Next Step",
    "- Current Stage: QA manual gate (qa_loop).",
    "- Reason: VeriPilot auto run reached the milestone acceptance limit before rerunning QA.",
    `- User Options: ${pilotUserOptions(reqDir, "<manual result or changed acceptance>", "build_loop")}`
  ];
  return lines.join("\n") + "\n";
}
function traceState(state, milestone) {
  const st = normalizeState(state);
  const auto = currentRun(st) || {};
  const acceptance = st.milestones && st.milestones[milestone] && st.milestones[milestone].acceptance || {};
  return {
    status: auto.status || "off",
    run_id: auto.run_id || null,
    current_loop: auto.current_loop || null,
    end_reason: auto.end_reason || null,
    acceptance_limit_default: auto.acceptance_limit_default || st.veripilot_auto_acceptance_limit_default || st.auto_acceptance_limit_default || DEFAULT_ACCEPTANCE_LIMIT,
    milestone: {
      id: milestone,
      total_attempts: acceptance.total_attempts || 0,
      total_auto_attempts: acceptance.total_auto_attempts || 0,
      current_auto_run_id: acceptance.current_auto_run_id || acceptance.current_auto_session_id || null,
      current_auto_attempts: acceptance.current_auto_attempts || 0,
      current_auto_limit: acceptance.current_auto_limit || null,
      last_decision: acceptance.last_decision || null
    }
  };
}
function arg(rest, name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : fallback;
}
function allArgs(rest, name) {
  const out = [];
  for (let i = 0; i < rest.length; i++) if (rest[i] === name && rest[i + 1]) out.push(rest[i + 1]);
  return out;
}
function parseLoops(value) {
  if (!value) return [];
  return String(value).split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
}

function runCli() {
  const [,, cmd, target, ...rest] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  try {
    if (cmd === "config") {
      const workspace = arg([target, ...rest], "--workspace", target && !target.startsWith("--") ? target : workspaceConfig.resolveWorkspaceRoot());
      const limit = positiveInt(arg(rest, "--acceptance-limit", arg(rest, "--limit")));
      if (!limit) throw new Error("--acceptance-limit <positive integer> required");
      fs.mkdirSync(workspace, { recursive: true });
      const loadedConfig = safeArtifacts.readJsonObjectIfExists(
        configPath(workspace),
        "pilot-auto config"
      );
      const cfg = loadedConfig.exists ? loadedConfig.value : {};
      cfg.acceptance_limit = limit;
      cfg.updated_at = now();
      writeAtomic(configPath(workspace), JSON.stringify(cfg, null, 2));
      console.log(`pilot-auto config: acceptance_limit=${limit}`);
      return;
    }
    const reqDir = target;
    if (!reqDir) throw new Error("<req-dir> required");
    const stateSnapshot = readStateSnapshot(reqDir);
    const state = stateSnapshot.state;
    if (cmd === "start") {
      startRun(reqDir, state, {
        limit: positiveInt(arg(rest, "--limit")),
        runId: arg(rest, "--run-id", arg(rest, "--session-id")),
        currentLoop: arg(rest, "--current-loop", state.current_loop || "plan_loop"),
        loops: parseLoops(arg(rest, "--loops")),
        disableLoops: allArgs(rest, "--disable-loop").flatMap(parseLoops),
        enableLoops: allArgs(rest, "--enable-loop").flatMap(parseLoops)
      });
      writeState(reqDir, state, stateSnapshot.loaded);
      console.log(`pilot-auto: started run=${state[STATE_KEY].run_id} limit=${state[STATE_KEY].acceptance_limit_default}`);
      return;
    }
    if (cmd === "stop") {
      stopRun(reqDir, state, {
        reason: arg(rest, "--reason", "manual_stop"),
        milestone: arg(rest, "--milestone", state.current_milestone || null),
        loop: arg(rest, "--loop", state.current_loop || null)
      });
      writeState(reqDir, state, stateSnapshot.loaded);
      console.log(`pilot-auto: stopped reason=${state[STATE_KEY] && state[STATE_KEY].end_reason || "manual_stop"}`);
      return;
    }
    if (cmd === "status") {
      const milestone = safeMilestone(arg(rest, "--milestone", state.current_milestone || "M1"));
      const out = traceState(state, milestone);
      if (rest.includes("--json")) console.log(JSON.stringify(out, null, 2));
      else {
        console.log("VeriPilot Auto");
        console.log(`- status: ${out.status}`);
        console.log(`- run: ${out.run_id || "none"}`);
        console.log(`- current_loop: ${out.current_loop || "none"}`);
        console.log(`- end_reason: ${out.end_reason || "none"}`);
        console.log(`- milestone: ${milestone}`);
        console.log(`- acceptance: ${out.milestone.current_auto_attempts}/${out.milestone.current_auto_limit || out.acceptance_limit_default} current auto run, ${out.milestone.total_attempts} total`);
      }
      return;
    }
    throw new Error(`unknown command: ${cmd}`);
  } catch (e) {
    console.error("pilot-auto.js error:", e.message);
    process.exit(1);
  }
}

module.exports = {
  DEFAULT_ACCEPTANCE_LIMIT,
  LOOP_NAMES,
  appendEvent,
  blockedReport,
  currentRun,
  defaultLimit,
  ensureMilestoneAcceptance,
  ensureRunForRequest,
  ensureSessionForRequest: ensureRunForRequest,
  normalizeRunId,
  prepareAcceptanceAttempt,
  readState,
  readStateSnapshot,
  recordAcceptanceAttempt,
  startRun,
  startSession: startRun,
  stopRun,
  stopSession: stopRun,
  traceState,
  writeState
};

if (require.main === module) runCli();
