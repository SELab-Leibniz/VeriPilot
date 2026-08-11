#!/usr/bin/env node
// pilot-check.js - consistency checks for PilotPlan.md, SR.md, PRD.md, and pilot-state.json.
// Exit 0 = all checks pass, 1 = any consistency failure.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pilotRelations = require("./pilot-relations.js");
const pilotProtocol = require("./pilot-protocol.js");
const planBinding = require("./plan-binding.js");
const safeArtifacts = require("./safe-artifacts.js");
const autoRunIntegrity = require("./auto-run-integrity.js");

const HELP = `pilot-check.js - PilotPlan consistency checker
  node lib/pilot-check.js <req-dir> [--state] [--write] [--approve-plan --approval-command "/veripilot:pilot approve" | --auto]

Checks:
  - PilotPlan.md exists and references real SR ids
  - milestone SR ids exist in SR.md
  - PRD.md references every planned SR id (skipped by --approve-plan)
  - PRD.md has an acceptance section when PilotPlan has acceptance summary (skipped by --approve-plan)
  - relations.json, when present, uses veripilot.relations.v1 and covers every planned SR
  - approved PilotPlan hash in pilot-state.json still matches current plan

Options:
  --state  read/write pilot-state.json drift fields
  --write  persist pilot-state.json updates
  --approve-plan  plan_loop-only: lock the current PilotPlan hash without requiring PRD.md;
                  requires an explicit approve command or a verified active auto run
  --plan-only     validate plan/SR/relations only, without requiring PRD.md; never
                  reads or writes state (used by loop-preflight during plan_loop)

Exit 0 = all PASS, 1 = any FAIL.`;

const [,, reqDir, ...rest] = process.argv;
if (!reqDir || reqDir === "--help" || reqDir === "-h") {
  console.log(HELP);
  process.exit(0);
}

const approvePlanFlag = rest.includes("--approve-plan");
// --plan-only validates plan/SR/relations consistency at plan_loop time, when
// PRD.md does not exist yet. It never touches state or approval.
const planOnlyFlag = rest.includes("--plan-only");
const useState = rest.includes("--state") || rest.includes("--write") || approvePlanFlag;
const writeStateFlag = rest.includes("--write");
const autoApprovalFlag = rest.includes("--auto");

function arg(name, fallback = null) {
  const index = rest.indexOf(name);
  return index >= 0 && rest[index + 1] && !String(rest[index + 1]).startsWith("--") ? rest[index + 1] : fallback;
}

function file(name) { return path.join(reqDir, name); }
function exists(name) { return fs.existsSync(file(name)); }
function read(name) { return fs.readFileSync(file(name), "utf8"); }
function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function writeJsonAtomic(p, obj, expectedSnapshot = undefined) {
  obj.updated_at = new Date().toISOString();
  const text = JSON.stringify(obj, null, 2);
  if (expectedSnapshot === undefined) safeArtifacts.writeFileAtomic(p, text);
  else safeArtifacts.writeFileAtomicIfUnchanged(p, text, expectedSnapshot, "authoritative pilot state");
}
function writePlanApprovalProof(state, planHash, approvalCommand) {
  const body = [
    "# Human Confirmation",
    "",
    "Gate: plan_loop",
    "Action: approve",
    `Request: ${path.basename(path.resolve(reqDir))}`,
    `Plan Hash: ${planHash}`,
    `SR Hash: ${state.plan_approval.sr_hash}`,
    `Relations Hash: ${state.plan_approval.relations_hash === null ? "none" : state.plan_approval.relations_hash}`,
    `Approved At: ${state.plan_approval.approved_at}`,
    `Actor: ${state.plan_approval.approved_by}`,
    `Approval Command: ${approvalCommand}`,
    ""
  ].join("\n");
  safeArtifacts.writeRootAtomic(reqDir, "gate-plan-human-confirmation.md", body);
}
function removePlanApprovalProof() {
  try {
    const proof = safeArtifacts.rootFile(reqDir, "gate-plan-human-confirmation.md");
    const stat = fs.lstatSync(proof);
    if (stat.isDirectory()) throw new Error("plan approval proof path must not be a directory");
    fs.unlinkSync(proof);
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
  }
}
function unique(items) { return [...new Set(items)]; }
function srIds(text) {
  return unique([...text.matchAll(/\bSR-\d+\b/g)].map(m => m[0]));
}
function milestoneIds(text) {
  return unique([...text.matchAll(/\bM\d+\b/gi)].map(m => m[0].toUpperCase()));
}
function valueAfterColon(line) {
  const i = line.search(/[:：]/);
  return i >= 0 ? line.slice(i + 1).trim() : "";
}
function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  const text = String(value).trim();
  if (!text || /^none|无$/i.test(text)) return [];
  return unique(text.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean));
}
function parseMilestones(plan) {
  const lines = plan.split(/\r?\n/);
  const milestones = {};
  let current = null;
  for (const line of lines) {
    const m = line.match(/^###\s+(M\d+)\s*:?\s*(.*)$/i);
    if (m) {
      current = m[1].toUpperCase();
      milestones[current] = milestones[current] || {
        title: m[2].trim(),
        srs: [],
        contains_srs: [],
        depends_on: [],
        priority: null
      };
      continue;
    }
    if (/^##\s+/.test(line)) {
      current = null;
      continue;
    }
    if (current) {
      const ids = srIds(line);
      if (ids.length) milestones[current].srs.push(...ids);
      if (/(contains?(?:\s+SR)?|包含|包含\s*SR|包含关系)\s*[:：]/i.test(line)) {
        milestones[current].contains_srs.push(...ids);
      }
      if (/(depends?\s+on|dependencies|依赖|前置|前置里程碑)\s*[:：]/i.test(line)) {
        milestones[current].depends_on.push(...milestoneIds(line).filter(id => id !== current));
      }
      if (/(priority|优先级)\s*[:：]/i.test(line)) {
        milestones[current].priority = valueAfterColon(line) || milestones[current].priority;
      }
    }
  }
  for (const id of Object.keys(milestones)) {
    milestones[id].srs = unique(milestones[id].srs);
    milestones[id].contains_srs = unique(milestones[id].contains_srs.length ? milestones[id].contains_srs : milestones[id].srs);
    milestones[id].depends_on = unique(milestones[id].depends_on);
  }
  return milestones;
}
function readStateSnapshot() {
  return safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "pilot-state.json",
    "authoritative pilot state"
  );
}
function rejectApprovalAfterFatalValidation(message) {
  if (!approvePlanFlag || !fs.existsSync(reqDir)) return;
  try {
    const stateSnapshot = readStateSnapshot();
    const state = stateSnapshot.exists ? stateSnapshot.value : { flow: "pilot-v1" };
    state.approved_plan_hash = null;
    delete state.plan_approval;
    delete state.pending_plan_approval;
    removePlanApprovalProof();
    state.plan_drift = false;
    state.stage = "plan_review";
    state.current_loop = "plan_loop";
    state.gate_status = "blocked";
    state.last_user_action = "approve";
    state.next_options = ["feedback", "back", "pause"];
    state.last_blocker = {
      type: "plan_validation",
      message: `PilotPlan approval rejected: ${message}`,
      failed_checks: ["fatal validation error"]
    };
    state.last_transition = {
      from: "plan_loop",
      to: "plan_loop",
      reason: "PilotPlan approval rejected because deterministic validation could not complete",
      action: "approve-plan-rejected",
      user_visible: true,
      approved_by_user: false
    };
    writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot);
  } catch {}
}
function makeState(planHash, milestones) {
  const entries = {};
  for (const [id, info] of Object.entries(milestones)) {
    entries[id] = { status: "pending", srs: info.srs };
    entries[id].contains_srs = info.contains_srs;
    entries[id].depends_on = info.depends_on;
    entries[id].priority = info.priority;
  }
  return {
    flow: "pilot-v1",
    stage: "plan_review",
    current_milestone: Object.keys(entries)[0] || null,
    approved_plan_hash: null,
    approved_prd_hash: null,
    current_plan_hash: planHash,
    milestones: entries,
    last_blocker: null,
    updated_at: null
  };
}
function mergeMilestones(state, milestones, drifted) {
  const previous = state.milestones && typeof state.milestones === "object"
    ? state.milestones
    : {};
  const ids = Object.keys(milestones);
  const next = {};
  let firstDrift = null;
  for (const id of ids) {
    const old = previous[id];
    const nextSrs = milestones[id].srs;
    if (!old) {
      next[id] = {
        status: "pending",
        srs: nextSrs,
        contains_srs: milestones[id].contains_srs,
        depends_on: milestones[id].depends_on,
        priority: milestones[id].priority
      };
      if (!firstDrift) firstDrift = id;
      continue;
    }
    const oldSrs = (old.srs || []).join(",");
    next[id] = {
      ...old,
      srs: nextSrs,
      contains_srs: milestones[id].contains_srs,
      depends_on: milestones[id].depends_on.length ? milestones[id].depends_on : asArray(old.depends_on),
      priority: milestones[id].priority || old.priority || null
    };
    if (oldSrs !== nextSrs.join(",")) {
      next[id].status = "needs_replan";
      if (!firstDrift) firstDrift = id;
    }
  }
  const removedIds = Object.keys(previous).filter(id => !milestones[id]);
  state.milestones = next;
  if (drifted && !firstDrift && removedIds.length === 0) firstDrift = ids[0] || null;
  if (firstDrift) {
    let mark = false;
    for (const id of ids) {
      if (id === firstDrift) mark = true;
      if (mark && next[id] && next[id].status === "accepted") {
        next[id].status = "needs_replan";
      }
    }
  }
  if (firstDrift || removedIds.includes(state.current_milestone) || !next[state.current_milestone]) {
    state.current_milestone = ids.find(id => next[id].status !== "accepted") || ids[0] || null;
  }
}

const results = [];
function check(name, ok, note = "") {
  results.push({ name, ok, note });
}

try {
  check("PilotPlan.md exists", exists("PilotPlan.md"));
  if (!exists("PilotPlan.md")) throw new Error("PilotPlan.md missing");
  const plan = read("PilotPlan.md");
  const planHash = hashText(plan);
  const milestones = parseMilestones(plan);
  const plannedSrIds = unique(Object.values(milestones).flatMap(m => m.srs));
  const relationGraph = pilotRelations.loadGraph(reqDir);
  const relationCheck = pilotRelations.validateGraph(relationGraph, reqDir);

  check("PilotPlan has at least one milestone", Object.keys(milestones).length > 0,
    "expected headings like '### M1: ...'");
  check("PilotPlan milestone references SR ids", plannedSrIds.length > 0,
    "expected SR-1 style ids under milestones");
  check("relations graph is valid", relationCheck.ok,
    relationCheck.errors.length ? relationCheck.errors.join("; ") : relationCheck.warnings.join("; "));
  check("relations graph records containment", Object.values(pilotRelations.milestoneInfoFromGraph(relationCheck.graph)).some(m => m.contains_srs.length > 0),
    "expected contains edges from milestones to SR ids");

  if (exists("SR.md")) {
    const sr = read("SR.md");
    const sourceSrIds = srIds(sr);
    const missing = plannedSrIds.filter(id => !sourceSrIds.includes(id));
    check("milestone SR ids exist in SR.md", missing.length === 0,
      missing.length ? `missing ${missing.join(", ")}` : "");
  } else {
    check("SR.md exists", false);
  }

  if (approvePlanFlag || planOnlyFlag) {
    check("PRD.md not required for plan validation", true,
      "PRD.md is generated later in contract_loop");
  } else if (exists("PRD.md")) {
    const prd = read("PRD.md");
    const missing = plannedSrIds.filter(id => !new RegExp(`\\b${id}\\b`).test(prd));
    check("PRD references every planned SR", missing.length === 0,
      missing.length ? `missing ${missing.join(", ")}` : "");
    const planHasAcceptance = /验收摘要|Acceptance/i.test(plan);
    const prdHasAcceptance = /^##.*验收清单/m.test(prd) || /Acceptance/i.test(prd);
    check("PRD has acceptance section for PilotPlan", !planHasAcceptance || prdHasAcceptance);
  } else {
    check("PRD.md exists", false);
  }

  const stateSnapshot = useState ? readStateSnapshot() : null;
  let state = stateSnapshot && stateSnapshot.exists ? stateSnapshot.value : null;
  if (useState) {
    if (!state) state = makeState(planHash, milestones);
    const approvedBefore = state.approved_plan_hash || null;
    const planChangedSinceApproval = Boolean(approvedBefore && approvedBefore !== planHash);
    const currentPlanChanged = Boolean(state.current_plan_hash && state.current_plan_hash !== planHash);
    check("approved PilotPlan hash matches current plan", approvePlanFlag || !planChangedSinceApproval,
      planChangedSinceApproval && !approvePlanFlag ? `approved=${approvedBefore} current=${planHash}` : "");
    const approvalRecord = state.plan_approval || null;
    let bindingDrift = null;
    if (!approvePlanFlag && approvalRecord
        && approvalRecord.schema_version === planBinding.SCHEMA_V2
        && approvedBefore === planHash) {
      const currentBinding = planBinding.computeBinding(reqDir);
      const drifting = [];
      if (approvalRecord.sr_hash !== currentBinding.sr_hash) drifting.push("SR.md");
      if (approvalRecord.relations_hash !== currentBinding.relations_hash) drifting.push("relations.json");
      if (drifting.length) bindingDrift = drifting;
    }
    check("plan approval binding matches SR.md and relations.json", !bindingDrift,
      bindingDrift ? `${bindingDrift.join(" and ")} changed after joint approval; re-approval is required` : "");
    mergeMilestones(state, milestones, planChangedSinceApproval || currentPlanChanged);
    pilotRelations.mergeIntoState(state, relationCheck.graph);
    for (const id of Object.keys(state.milestones || {})) {
      if (!milestones[id]) delete state.milestones[id];
    }
    if (!state.current_milestone || !state.milestones[state.current_milestone]) {
      const ids = Object.keys(milestones);
      state.current_milestone = ids.find(id => state.milestones[id].status !== "accepted") || ids[0] || null;
    }
    state.relations_valid = relationCheck.ok;
    state.relations_errors = relationCheck.errors;
    state.relations_warnings = relationCheck.warnings;
    state.current_plan_hash = planHash;
    state.plan_drift = planChangedSinceApproval || Boolean(bindingDrift);
    if (planChangedSinceApproval && !approvePlanFlag) {
      state.stage = "plan_review";
      state.last_blocker = {
        type: "plan_drift",
        message: "PilotPlan.md changed after approval; affected milestones require review.",
        current_plan_hash: planHash,
        approved_plan_hash: approvedBefore
      };
    } else if (bindingDrift && !approvePlanFlag) {
      state.stage = "plan_review";
      state.last_blocker = {
        type: "plan_binding_drift",
        message: `${bindingDrift.join(" and ")} changed after joint plan approval; affected milestones require review and re-approval.`,
        current_plan_hash: planHash,
        approved_plan_hash: approvedBefore
      };
    }
    if (approvePlanFlag) {
      const approvalCommand = arg("--approval-command", process.env.VERIPILOT_APPROVAL_COMMAND || null);
      const autoRun = state.veripilot_auto && state.veripilot_auto.status === "running" ? state.veripilot_auto : null;
      const approvedAt = new Date().toISOString();
      const explicitHumanApproval = !autoApprovalFlag
        && pilotProtocol.isExplicitPilotApprove(approvalCommand, path.basename(path.resolve(reqDir)));
      const autoProvenance = autoApprovalFlag && autoRun
        ? autoRunIntegrity.inspectAction(reqDir, autoRun, approvedAt, {
          requireRunning: true,
          expectedRunId: autoRun.run_id
        })
        : { ok: false, reason: "no active auto run" };
      const verifiedAutoApproval = autoApprovalFlag && autoProvenance.ok;
      check("plan approval is explicitly authorized", explicitHumanApproval || verifiedAutoApproval,
        autoApprovalFlag
          ? `--auto approval requires a verified active veripilot_auto run: ${autoProvenance.reason}`
          : `use ${pilotProtocol.approvalCommandHelp(path.basename(path.resolve(reqDir)))}`);
      state.pending_plan_approval = {
        authorized: explicitHumanApproval || verifiedAutoApproval,
        mode: verifiedAutoApproval ? "auto" : explicitHumanApproval ? "human" : "invalid",
        approved_at: approvedAt,
        approval_command: explicitHumanApproval ? approvalCommand : null,
        auto_run_id: verifiedAutoApproval ? autoRun.run_id : null
      };
    }
    const validationFailures = results.filter(result => !result.ok);
    if (approvePlanFlag && validationFailures.length === 0) {
      state.approved_plan_hash = planHash;
      state.plan_drift = false;
      state.last_blocker = null;
      state.gate_status = "approved";
      state.last_user_action = "approve";
      const pendingApproval = state.pending_plan_approval;
      const jointBinding = planBinding.computeBinding(reqDir);
      state.plan_approval = {
        schema_version: planBinding.SCHEMA_V2,
        plan_hash: planHash,
        sr_hash: jointBinding.sr_hash,
        relations_hash: jointBinding.relations_hash,
        mode: pendingApproval.mode,
        approved_at: pendingApproval.approved_at,
        approved_by: pendingApproval.mode === "auto" ? "auto" : "user",
        approval_command: pendingApproval.approval_command,
        auto_run_id: pendingApproval.auto_run_id
      };
      delete state.pending_plan_approval;
      if (state.plan_approval.mode === "human") {
        writePlanApprovalProof(state, planHash, state.plan_approval.approval_command);
      } else {
        removePlanApprovalProof();
      }
      state.next_options = ["continue"];
      state.last_transition = {
        from: state.current_loop || "plan_loop",
        to: "selection_loop",
        reason: "PilotPlan approved by user and hash locked in pilot-state.json",
        action: "approve-plan",
        user_visible: true,
        approved_by_user: pendingApproval.mode === "human"
      };
      if (!state.current_loop || state.current_loop === "plan_loop") state.current_loop = "selection_loop";
    } else if (approvePlanFlag) {
      state.approved_plan_hash = null;
      delete state.plan_approval;
      delete state.pending_plan_approval;
      removePlanApprovalProof();
      state.plan_drift = false;
      state.stage = "plan_review";
      state.current_loop = "plan_loop";
      state.gate_status = "blocked";
      state.last_user_action = "approve";
      state.next_options = ["feedback", "back", "pause"];
      state.last_blocker = {
        type: "plan_validation",
        message: `PilotPlan approval rejected: ${validationFailures.map(result => result.name).join("; ")}`,
        failed_checks: validationFailures.map(result => result.name),
        current_plan_hash: planHash
      };
      state.last_transition = {
        from: state.current_loop || "plan_loop",
        to: "plan_loop",
        reason: "PilotPlan approval rejected because deterministic validation failed",
        action: "approve-plan-rejected",
        user_visible: true,
        approved_by_user: false
      };
    }
    if (writeStateFlag || approvePlanFlag) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot);
  }

  let fail = 0;
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.note ? "  [" + r.note + "]" : ""}`);
    if (!r.ok) fail++;
  }
  console.log(fail === 0 ? "pilot-check: ALL PASS" : `pilot-check: ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
} catch (e) {
  rejectApprovalAfterFatalValidation(e.message);
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.note ? "  [" + r.note + "]" : ""}`);
  }
  console.error("pilot-check.js error:", e.message);
  process.exit(1);
}
