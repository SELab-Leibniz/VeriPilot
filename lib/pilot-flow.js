#!/usr/bin/env node
// pilot-flow.js - milestone ordering/dependency guard for /pilot.
// Exit 0 = requested transition is allowed, 1 = blocked/invalid.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pilotRelations = require("./pilot-relations.js");
const workspaceReadme = require("./workspace-readme.js");
const approvalIntegrity = require("./approval-integrity.js");
const workflowIntegrity = require("./workflow-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");

const HELP = `pilot-flow.js - VeriPilot milestone dependency guard
  node lib/pilot-flow.js next <req-dir>
  node lib/pilot-flow.js enter-build <req-dir> --milestone M1 [--write]

Rules:
  - milestones run in PilotPlan order
  - hard dependencies come from relations.json "requires" edges, or legacy "Depends on" lines
  - soft sequencing must use sequenced_after / validates_after / shares_component, not requires
  - enter-build only succeeds for the first runnable milestone
  - planning metadata such as priority, relation notes, and milestone granularity is copied into pilot-state.json

Exit 0 = allowed/found, 1 = blocked or done.`;

const [,, cmd, reqDir, ...rest] = process.argv;
if (!cmd || cmd === "--help" || cmd === "-h" || !reqDir) {
  console.log(HELP);
  process.exit(0);
}

function file(name) { return path.join(reqDir, name); }
function readText(name) { return fs.readFileSync(file(name), "utf8").replace(/^\uFEFF/, ""); }
function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function readStateSnapshot() {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "pilot-state.json",
    "authoritative pilot state"
  );
  return { loaded, state: loaded.exists ? loaded.value : {} };
}
function writeJsonAtomic(p, obj, expectedSnapshot) {
  obj.updated_at = new Date().toISOString();
  safeArtifacts.writeFileAtomicIfUnchanged(
    p,
    JSON.stringify(obj, null, 2),
    expectedSnapshot,
    "authoritative pilot state"
  );
  refreshReadme(obj.current_milestone);
}
function refreshReadme(milestone) {
  try { workspaceReadme.updateReadme(reqDir, { milestone }); }
  catch {}
}
function unique(items) { return [...new Set(items)]; }
function srIds(text) { return unique([...text.matchAll(/\bSR-\d+\b/g)].map(m => m[0])); }
function milestoneIds(text) { return unique([...text.matchAll(/\bM\d+\b/gi)].map(m => m[0].toUpperCase())); }
function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  const text = String(value).trim();
  if (!text || /^none|无$/i.test(text)) return [];
  return unique(text.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean));
}
function valueAfterColon(line) {
  const i = line.search(/[:：]/);
  return i >= 0 ? line.slice(i + 1).trim() : "";
}
function pushNote(target, line) {
  const note = valueAfterColon(line) || line.trim().replace(/^[-*]\s*/, "");
  if (note) target.push(note);
}
function parseGranularity(plan) {
  const result = { granularity: null, reason: null, recommended: null, source: null };
  for (const line of plan.split(/\r?\n/)) {
    if (/(granularity|milestone\s+granularity|拆解粒度|里程碑粒度|颗粒度)\s*[:：]/i.test(line)) {
      const value = valueAfterColon(line).toLowerCase();
      const m = value.match(/\b(coarse|normal|fine)\b/);
      result.granularity = m ? m[1] : valueAfterColon(line);
    }
    if (/(granularity reason|milestone granularity reason|拆解粒度理由|里程碑粒度理由|颗粒度理由|选择理由)\s*[:：]/i.test(line) && !result.reason) {
      result.reason = valueAfterColon(line);
    }
    if (/(recommended|推荐项|是否推荐)\s*[:：]/i.test(line) && result.recommended === null) {
      result.recommended = /true|yes|是|推荐/i.test(valueAfterColon(line));
    }
    if (/(granularity source|milestone granularity source|颗粒度来源|里程碑粒度来源|选择来源|source)\s*[:：]/i.test(line) && !result.source) {
      result.source = valueAfterColon(line);
    }
  }
  return result;
}
function parseMilestones(plan) {
  const lines = plan.split(/\r?\n/);
  const milestones = {};
  let current = null;
  let inContainmentBlock = false;
  for (const line of lines) {
    const m = line.match(/^###\s+(M\d+)\s*:?\s*(.*)$/i);
    if (m) {
      current = m[1].toUpperCase();
      inContainmentBlock = false;
      milestones[current] = milestones[current] || {
        title: m[2].trim(),
        srs: [],
        contains_srs: [],
        containment_notes: [],
        depends_on: [],
        priority: null,
        relation_notes: [],
        planning_notes: []
      };
      continue;
    }
    if (/^##\s+/.test(line)) {
      current = null;
      inContainmentBlock = false;
      continue;
    }
    if (!current) continue;
    milestones[current].srs.push(...srIds(line));
    if (/(depends?\s+on|dependencies|依赖|前置|前置里程碑)\s*[:：]/i.test(line)) {
      milestones[current].depends_on.push(...milestoneIds(line).filter(id => id !== current));
    }
    if (/(contains?(?:\s+SR)?|包含|包含\s*SR|包含关系)\s*[:：]/i.test(line)) {
      inContainmentBlock = true;
      milestones[current].contains_srs.push(...srIds(line));
      if (srIds(line).length) pushNote(milestones[current].containment_notes, line);
    } else if (inContainmentBlock && srIds(line).length) {
      milestones[current].contains_srs.push(...srIds(line));
      const note = line.trim().replace(/^[-*]\s*/, "");
      if (note) milestones[current].containment_notes.push(note);
    } else if (line.trim() && !/^[-*]\s+/.test(line.trim())) {
      inContainmentBlock = false;
    }
    if (/(priority|优先级)\s*[:：]/i.test(line)) {
      milestones[current].priority = valueAfterColon(line) || milestones[current].priority;
    }
    if (/(relation|related|相关性|包含关系|依赖关系)\s*[:：]/i.test(line)) {
      pushNote(milestones[current].relation_notes, line);
    }
    if (/(planning|order reason|规划顺序|顺序理由|排序理由|reason|理由)\s*[:：]/i.test(line)) {
      pushNote(milestones[current].planning_notes, line);
    }
  }
  for (const info of Object.values(milestones)) {
    info.srs = unique(info.srs);
    info.contains_srs = unique(info.contains_srs.length ? info.contains_srs : info.srs);
    info.containment_notes = unique(info.containment_notes);
    info.depends_on = unique(info.depends_on);
    info.relation_notes = unique(info.relation_notes);
    info.planning_notes = unique(info.planning_notes);
  }
  return milestones;
}
function orderedEntries(milestones) {
  return Object.entries(milestones).sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1)));
}
function statusOf(state, id) {
  return state.milestones && state.milestones[id] && state.milestones[id].status || "pending";
}
function blockersFor(state, milestones, id) {
  const blockers = [];
  const info = milestones[id];
  if (!info) return [`${id}: missing in PilotPlan`];
  for (const dep of info.depends_on || []) {
    if (statusOf(state, dep) !== "accepted") blockers.push(`${dep}: dependency is ${statusOf(state, dep)}`);
  }
  return blockers;
}
function nextRunnable(state, milestones) {
  let firstBlocked = null;
  for (const [id] of orderedEntries(milestones)) {
    if (statusOf(state, id) === "accepted") continue;
    const blockers = blockersFor(state, milestones, id);
    if (!blockers.length) return { id, blockers: [] };
    if (!firstBlocked) firstBlocked = { id, blockers };
  }
  return firstBlocked || { id: null, blockers: [] };
}

try {
  const plan = readText("PilotPlan.md");
  const planHash = hashText(plan);
  const milestones = parseMilestones(plan);
  const relationGraph = pilotRelations.loadGraph(reqDir);
  const relationCheck = pilotRelations.validateGraph(relationGraph, reqDir);
  if (!relationCheck.ok) {
    console.error(`blocked: invalid relations graph: ${relationCheck.errors.join("; ")}`);
    process.exit(1);
  }
  const relationMilestones = pilotRelations.milestoneInfoFromGraph(relationCheck.graph);
  for (const [id, info] of Object.entries(relationMilestones)) {
    if (!milestones[id]) continue;
    milestones[id].srs = info.srs.length ? info.srs : milestones[id].srs;
    milestones[id].contains_srs = info.contains_srs.length ? info.contains_srs : milestones[id].contains_srs;
    milestones[id].depends_on = info.depends_on.length ? info.depends_on : milestones[id].depends_on;
    milestones[id].sequenced_after = info.sequenced_after || [];
    milestones[id].validates_after = info.validates_after || [];
    milestones[id].shares_component = info.shares_component || [];
    milestones[id].related_to = info.related_to || [];
    milestones[id].conflicts_with = info.conflicts_with || [];
  }
  const granularity = parseGranularity(plan);
  const stateSnapshot = readStateSnapshot();
  const state = stateSnapshot.state;
  const approvedPlanHash = state.approved_plan_hash || null;
  const planApprovalMissing = !approvedPlanHash;
  const approvalGate = approvalIntegrity.inspectPlanApproval(reqDir, state, planHash);
  const livePlanDrift = Boolean(approvedPlanHash && approvedPlanHash !== planHash);
  const planDrift = Boolean(state.plan_drift || livePlanDrift);
  state.current_plan_hash = planHash;
  if (planDrift) {
    state.plan_drift = true;
    state.current_plan_hash = planHash;
    state.last_blocker = {
      type: "plan_drift",
      message: "PilotPlan.md changed after approval; resolve plan drift before continuing milestone flow.",
      current_plan_hash: planHash,
      approved_plan_hash: approvedPlanHash
    };
  }
  pilotRelations.mergeIntoState(state, relationCheck.graph);
  state.relations_valid = relationCheck.ok;
  state.relations_errors = relationCheck.errors;
  state.relations_warnings = relationCheck.warnings;
  state.milestones = state.milestones || {};
  for (const id of Object.keys(state.milestones)) {
    if (!milestones[id]) delete state.milestones[id];
  }
  if (granularity.granularity) state.plan_granularity = granularity.granularity;
  if (granularity.reason) state.plan_granularity_reason = granularity.reason;
  if (granularity.recommended !== null) state.plan_granularity_recommended = granularity.recommended;
  if (granularity.source) state.plan_granularity_source = granularity.source;
  for (const [id, info] of Object.entries(milestones)) {
    state.milestones[id] = state.milestones[id] || { status: "pending", srs: info.srs };
    state.milestones[id].srs = info.srs;
    state.milestones[id].contains_srs = info.contains_srs;
    state.milestones[id].containment_notes = info.containment_notes;
    state.milestones[id].depends_on = info.depends_on.length ? info.depends_on : asArray(state.milestones[id].depends_on);
    state.milestones[id].sequenced_after = info.sequenced_after || state.milestones[id].sequenced_after || [];
    state.milestones[id].validates_after = info.validates_after || state.milestones[id].validates_after || [];
    state.milestones[id].shares_component = info.shares_component || state.milestones[id].shares_component || [];
    state.milestones[id].related_to = info.related_to || state.milestones[id].related_to || [];
    state.milestones[id].conflicts_with = info.conflicts_with || state.milestones[id].conflicts_with || [];
    state.milestones[id].priority = info.priority;
    state.milestones[id].relation_notes = info.relation_notes;
    state.milestones[id].planning_notes = info.planning_notes;
  }
  if (!state.current_milestone || !milestones[state.current_milestone]) {
    state.current_milestone = orderedEntries(milestones)
      .map(([id]) => id)
      .find(id => statusOf(state, id) !== "accepted")
      || orderedEntries(milestones)[0]?.[0]
      || null;
  }

  if (cmd === "next") {
    if (planApprovalMissing || !approvalGate.ok) {
      console.log("blocked plan_approval_required: PilotPlan.md has not been explicitly approved");
      process.exit(1);
    }
    if (planDrift) {
      console.log(`blocked plan_drift: approved=${approvedPlanHash} current=${planHash}`);
      process.exit(1);
    }
    const next = nextRunnable(state, milestones);
    if (!next.id) {
      console.log("done");
      process.exit(1);
    }
    if (next.blockers.length) {
      console.log(`blocked ${next.id}: ${next.blockers.join("; ")}`);
      process.exit(1);
    }
    console.log(next.id);
    process.exit(0);
  }

  if (cmd === "enter-build") {
    const mIdx = rest.indexOf("--milestone");
    const milestone = (mIdx >= 0 ? String(rest[mIdx + 1] || "") : state.current_milestone || "").toUpperCase();
    const write = rest.includes("--write");
    if (!milestone) throw new Error("--milestone Mx required");
    if (!milestones[milestone]) {
      console.error(`blocked ${milestone}: milestone is not present in the current PilotPlan.md`);
      process.exit(1);
    }
    if (statusOf(state, milestone) === "accepted") {
      state.last_blocker = {
        type: "milestone_already_accepted",
        milestone,
        message: `${milestone} is already accepted and cannot be reopened by enter-build.`
      };
      if (write) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
      console.error(`blocked ${milestone}: milestone is already accepted`);
      process.exit(1);
    }
    if (planApprovalMissing || !approvalGate.ok) {
      state.current_loop = "awaiting_human";
      state.gate_status = "blocked";
      state.last_blocker = {
        type: "plan_approval_required",
        milestone,
        message: `PilotPlan.md must pass validation and be explicitly approved before build_loop: ${approvalGate.reason}`
      };
      if (write) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
      console.error(`blocked ${milestone}: PilotPlan.md has not been explicitly approved`);
      process.exit(1);
    }
    if (planDrift) {
      if (write) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
      console.error(`blocked ${milestone}: PilotPlan.md drift must be resolved (approved=${approvedPlanHash} current=${planHash})`);
      process.exit(1);
    }
    const workflowGate = workflowIntegrity.inspectPreBuild(reqDir);
    if (!workflowGate.ok) {
      const failed = workflowGate.checks.filter(check => !check.ok).map(check => check.name);
      state.current_loop = "contract_loop";
      state.gate_status = "blocked";
      state.last_blocker = {
        type: "workflow_integrity",
        milestone,
        message: `Pre-build workflow integrity failed: ${failed.join(", ")}`
      };
      if (write) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
      console.error(`blocked ${milestone}: pre-build workflow integrity failed: ${failed.join(", ")}`);
      process.exit(1);
    }
    const firstRunnable = nextRunnable(state, milestones);
    if (firstRunnable.id !== milestone) {
      const reason = firstRunnable.id
        ? `${firstRunnable.id} is the first runnable milestone`
        : `no milestone is runnable${firstRunnable.blockers.length ? `: ${firstRunnable.blockers.join("; ")}` : ""}`;
      state.current_loop = "awaiting_human";
      state.gate_status = "blocked";
      state.last_blocker = { type: "milestone_order", milestone, message: reason };
      if (write) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
      console.error(`blocked ${milestone}: ${reason}`);
      process.exit(1);
    }
    const blockers = blockersFor(state, milestones, milestone);
    if (blockers.length) {
      state.current_loop = "awaiting_human";
      state.gate_status = "blocked";
      state.last_blocker = {
        type: "milestone_dependency",
        milestone,
        message: blockers.join("; ")
      };
      if (write) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
      console.error(`blocked ${milestone}: ${blockers.join("; ")}`);
      process.exit(1);
    }
    state.current_loop = "build_loop";
    state.gate_status = "approved";
    state.current_milestone = milestone;
    state.milestones[milestone].status = "in_progress";
    state.last_planning_trace = {
      milestone,
      priority: state.milestones[milestone].priority || null,
      contains_srs: state.milestones[milestone].contains_srs || [],
      containment_notes: state.milestones[milestone].containment_notes || [],
      depends_on: state.milestones[milestone].depends_on || [],
      sequenced_after: state.milestones[milestone].sequenced_after || [],
      validates_after: state.milestones[milestone].validates_after || [],
      shares_component: state.milestones[milestone].shares_component || [],
      related_to: state.milestones[milestone].related_to || [],
      conflicts_with: state.milestones[milestone].conflicts_with || [],
      relation_notes: state.milestones[milestone].relation_notes || [],
      planning_notes: state.milestones[milestone].planning_notes || [],
      granularity: state.plan_granularity || null,
      granularity_reason: state.plan_granularity_reason || null,
      granularity_recommended: state.plan_granularity_recommended ?? null,
      granularity_source: state.plan_granularity_source || null
    };
    state.last_transition = {
      from: "contract_loop",
      to: "build_loop",
      reason: `${milestone} dependencies accepted; entering build_loop with planning trace recorded`,
      action: "enter-build",
      user_visible: true,
      approved_by_user: false,
      approval_basis: {
        type: "approved_plan_hash",
        hash: approvedPlanHash
      }
    };
    state.last_blocker = null;
    if (write) writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
    console.log(`enter-build ${milestone}: allowed`);
    process.exit(0);
  }

  console.error(`unknown command: ${cmd}`);
  process.exit(1);
} catch (e) {
  console.error("pilot-flow.js error:", e.message);
  process.exit(1);
}
