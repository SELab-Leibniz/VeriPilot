#!/usr/bin/env node
// gate-consume.js - the Runtime's single seam for applying a gate result.
//
// A gate decides; only the Runtime advances. Before this module the decision and
// the state transition lived in separate commands, so a gate could print
// "accepted" while the milestone stayed pending, and advancing required knowing
// which extra commands to run. Consumption is now one atomic step that either
// applies the whole transition or changes nothing:
//   - the result must still be bound to the current plan, PRD, and evidence
//   - a result can be consumed exactly once (append-only consumption records)
//   - accepting a milestone also selects the next runnable one
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const safeArtifacts = require("./safe-artifacts.js");
const pilotRelations = require("./pilot-relations.js");

const GATE_RESULT_SCHEMA = "veripilot.gate_result.v1";
const CONSUMPTION_SCHEMA = "veripilot.gate_consumption.v1";
const RESULTS_FILE = "gate-results.jsonl";
const CONSUMPTIONS_FILE = "gate-consumptions.jsonl";

const HELP = `gate-consume.js - apply a recorded gate result to workflow state
  node lib/gate-consume.js <req-dir> --milestone M1 [--gate-run <id>] [--json]
  node lib/gate-consume.js <req-dir> --list [--json]

A gate result is consumable once, only while it is still bound to the current
PilotPlan, PRD, and evidence. Consumption applies the milestone status, the next
runnable milestone, and the loop transition in one atomic state write.

Exit 0 = consumed, 1 = refused.`;

function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^﻿/, "")).digest("hex").slice(0, 16);
}
function artifactsDir(reqDir) { return path.join(reqDir, "artifacts"); }
function readJsonl(reqDir, name) {
  const file = path.join(artifactsDir(reqDir), name);
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); }
  catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
  return text.split(/\r?\n/).filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}
function readFileIfExists(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch { return null; }
}

function gateResults(reqDir, milestone) {
  const consumedIds = new Set(readJsonl(reqDir, CONSUMPTIONS_FILE)
    .filter(record => record.schema_version === CONSUMPTION_SCHEMA)
    .map(record => String(record.gate_run_id || "")));
  return readJsonl(reqDir, RESULTS_FILE)
    .filter(record => record.schema_version === GATE_RESULT_SCHEMA)
    .filter(record => !milestone || String(record.milestone || "").toUpperCase() === String(milestone).toUpperCase())
    .map(record => ({ ...record, consumed: consumedIds.has(String(record.gate_run_id || "")) }));
}

// The decision described a specific set of inputs. If any of them moved, the
// decision no longer describes reality and must be re-earned rather than applied.
function bindingIsCurrent(reqDir, record, state) {
  const bindings = record.bindings || {};
  const plan = readFileIfExists(path.join(reqDir, "PilotPlan.md"));
  const prd = readFileIfExists(path.join(reqDir, "PRD.md"));
  if (bindings.approved_plan_hash && state && state.approved_plan_hash
      && bindings.approved_plan_hash !== state.approved_plan_hash) {
    return { ok: false, reason: "gate result is bound to a different approved PilotPlan hash" };
  }
  if (bindings.approved_plan_hash && plan !== null && hashText(plan) !== bindings.approved_plan_hash) {
    return { ok: false, reason: "PilotPlan.md changed after the gate ran" };
  }
  if (bindings.prd_hash && prd !== null && hashText(prd) !== bindings.prd_hash) {
    return { ok: false, reason: "PRD.md changed after the gate ran; re-run QA before consuming" };
  }
  return { ok: true, reason: "" };
}

function planOrder(reqDir) {
  const plan = readFileIfExists(path.join(reqDir, "PilotPlan.md"));
  if (!plan) return [];
  return Object.keys(pilotRelations.parseMilestones(plan));
}

function nextRunnable(state, order, justAccepted) {
  const milestones = state.milestones || {};
  const ids = order.length ? order : Object.keys(milestones);
  for (const id of ids) {
    const entry = milestones[id] || {};
    if (String(entry.status || "").toLowerCase() === "accepted") continue;
    const blockers = (entry.depends_on || []).filter(dep => {
      const depStatus = String((milestones[dep] || {}).status || "").toLowerCase();
      return depStatus !== "accepted";
    });
    if (!blockers.length) return { id, blockers: [] };
  }
  return { id: justAccepted || null, blockers: [] };
}

function statusForDecision(decision) {
  const value = String(decision || "").toLowerCase();
  if (value === "accepted" || value === "visual_deferred") return "accepted";
  if (value === "awaiting_human") return "awaiting_human";
  return "qa_failed";
}

function consume(reqDir, options = {}) {
  const milestone = String(options.milestone || "").toUpperCase();
  if (!milestone) return { ok: false, applied: false, reason: "--milestone is required" };

  const snapshot = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, "pilot-state.json", "authoritative pilot state");
  if (!snapshot.exists) return { ok: false, applied: false, reason: "pilot-state.json is missing" };
  const state = snapshot.value;

  const candidates = gateResults(reqDir, milestone).filter(record => !record.consumed)
    .filter(record => !options.gateRunId || String(record.gate_run_id) === String(options.gateRunId));
  if (!candidates.length) {
    const all = gateResults(reqDir, milestone);
    return {
      ok: false,
      applied: false,
      reason: all.length
        ? `no unconsumed gate result for ${milestone}; the latest was already consumed`
        : `no unconsumed gate result recorded for ${milestone}; run pilot-qa first`
    };
  }
  const record = candidates[candidates.length - 1];

  const binding = bindingIsCurrent(reqDir, record, state);
  if (!binding.ok) return { ok: false, applied: false, reason: binding.reason, gate_run_id: record.gate_run_id };

  const status = statusForDecision(record.decision);
  state.milestones = state.milestones || {};
  state.milestones[milestone] = state.milestones[milestone] || {};
  state.milestones[milestone].status = status;

  const accepted = status === "accepted";
  const next = accepted ? nextRunnable(state, planOrder(reqDir), milestone) : { id: milestone, blockers: [] };
  state.current_milestone = next.id || milestone;
  state.current_loop = accepted ? (next.id && next.id !== milestone ? "build_loop" : "qa_loop") : "build_loop";
  state.gate_status = "consumed";
  state.stage = accepted ? "qa_accepted" : String(record.decision || "rejected");
  const transition = {
    from: "qa_loop",
    to: state.current_loop,
    reason: accepted
      ? `gate result for ${milestone} consumed: milestone accepted${next.id && next.id !== milestone ? `, advancing to ${next.id}` : ""}`
      : `gate result for ${milestone} consumed: ${record.decision}`,
    action: "consume-gate",
    user_visible: true,
    approved_by_user: false,
    gate_run_id: record.gate_run_id
  };
  state.last_transition = transition;
  state.updated_at = new Date().toISOString();

  safeArtifacts.writeRequestRootAtomicIfUnchanged(
    reqDir,
    "pilot-state.json",
    JSON.stringify(state, null, 2) + "\n",
    snapshot,
    "authoritative pilot state"
  );
  safeArtifacts.appendRoot(reqDir, CONSUMPTIONS_FILE, JSON.stringify({
    schema_version: CONSUMPTION_SCHEMA,
    gate_run_id: record.gate_run_id,
    milestone,
    decision: record.decision,
    milestone_status: status,
    next_milestone: state.current_milestone,
    consumed_at: new Date().toISOString()
  }) + "\n");

  return { ok: true, applied: true, reason: "", gate_run_id: record.gate_run_id, decision: record.decision, transition };
}

function recordGateResult(reqDir, record) {
  safeArtifacts.appendRoot(reqDir, RESULTS_FILE, JSON.stringify({
    schema_version: GATE_RESULT_SCHEMA,
    ...record
  }) + "\n");
}

module.exports = { GATE_RESULT_SCHEMA, CONSUMPTION_SCHEMA, consume, gateResults, recordGateResult, hashText };

if (require.main === module) {
  const [, , reqDir, ...rest] = process.argv;
  if (!reqDir || reqDir === "--help" || reqDir === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  const arg = name => {
    const index = rest.indexOf(name);
    return index >= 0 && rest[index + 1] && !String(rest[index + 1]).startsWith("--") ? rest[index + 1] : null;
  };
  try {
    if (rest.includes("--list")) {
      const list = gateResults(reqDir, arg("--milestone"));
      if (rest.includes("--json")) console.log(JSON.stringify(list, null, 2));
      else for (const item of list) {
        console.log(`${item.consumed ? "consumed " : "pending  "} ${item.milestone} ${item.decision} ${item.gate_run_id}`);
      }
      process.exit(0);
    }
    const result = consume(reqDir, { milestone: arg("--milestone"), gateRunId: arg("--gate-run") });
    if (rest.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else console.log(result.ok
      ? `consumed ${result.gate_run_id}: ${result.transition.reason}`
      : `refused: ${result.reason}`);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error(`gate-consume.js error: ${error.message}`);
    process.exit(1);
  }
}
