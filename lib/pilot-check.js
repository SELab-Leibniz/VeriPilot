#!/usr/bin/env node
// pilot-check.js - consistency checks for PilotPlan.md, SR.md, PRD.md, and pilot-state.json.
// Exit 0 = all checks pass, 1 = any consistency failure.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pilotRelations = require("./pilot-relations.js");

const HELP = `pilot-check.js - PilotPlan consistency checker
  node lib/pilot-check.js <req-dir> [--state] [--write] [--approve-plan]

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
  --approve-plan  plan_loop-only: lock the current PilotPlan hash without requiring PRD.md

Exit 0 = all PASS, 1 = any FAIL.`;

const [,, reqDir, ...rest] = process.argv;
if (!reqDir || reqDir === "--help" || reqDir === "-h") {
  console.log(HELP);
  process.exit(0);
}

const approvePlanFlag = rest.includes("--approve-plan");
const useState = rest.includes("--state") || rest.includes("--write") || approvePlanFlag;
const writeStateFlag = rest.includes("--write");

function file(name) { return path.join(reqDir, name); }
function exists(name) { return fs.existsSync(file(name)); }
function read(name) { return fs.readFileSync(file(name), "utf8"); }
function hashText(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}
function writeJsonAtomic(p, obj) {
  obj.updated_at = new Date().toISOString();
  fs.writeFileSync(p + ".tmp", JSON.stringify(obj, null, 2));
  fs.renameSync(p + ".tmp", p);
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
function readState() {
  const p = file("pilot-state.json");
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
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
  state.milestones = state.milestones || {};
  const ids = Object.keys(milestones);
  let firstDrift = null;
  for (const id of ids) {
    const old = state.milestones[id];
    const nextSrs = milestones[id].srs;
    if (!old) {
      state.milestones[id] = { status: "pending", srs: nextSrs };
      state.milestones[id].contains_srs = milestones[id].contains_srs;
      state.milestones[id].depends_on = milestones[id].depends_on;
      state.milestones[id].priority = milestones[id].priority;
      if (!firstDrift) firstDrift = id;
      continue;
    }
    old.contains_srs = milestones[id].contains_srs;
    old.depends_on = milestones[id].depends_on.length ? milestones[id].depends_on : asArray(old.depends_on);
    old.priority = milestones[id].priority || old.priority || null;
    const oldSrs = (old.srs || []).join(",");
    if (oldSrs !== nextSrs.join(",")) {
      state.milestones[id] = { ...old, status: "needs_replan", srs: nextSrs };
      if (!firstDrift) firstDrift = id;
    }
  }
  for (const id of Object.keys(state.milestones)) {
    if (!milestones[id]) {
      state.milestones[id].status = "needs_replan";
      if (!firstDrift) firstDrift = id;
    }
  }
  if (drifted && !firstDrift) firstDrift = ids[0] || null;
  if (firstDrift) {
    let mark = false;
    for (const id of ids) {
      if (id === firstDrift) mark = true;
      if (mark && state.milestones[id] && state.milestones[id].status === "accepted") {
        state.milestones[id].status = "needs_replan";
      }
    }
  }
  if (!state.current_milestone || !state.milestones[state.current_milestone]) {
    state.current_milestone = ids[0] || null;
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

  if (approvePlanFlag) {
    check("PRD.md not required for plan approval", true,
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

  let state = useState ? readState() : null;
  if (useState) {
    if (!state) state = makeState(planHash, milestones);
    pilotRelations.mergeIntoState(state, relationCheck.graph);
    state.relations_valid = relationCheck.ok;
    state.relations_errors = relationCheck.errors;
    state.relations_warnings = relationCheck.warnings;
    if (approvePlanFlag) {
      state.approved_plan_hash = planHash;
      state.plan_drift = false;
      state.last_blocker = null;
      state.gate_status = "approved";
      state.last_user_action = "approve";
      state.next_options = ["continue"];
      state.last_transition = {
        from: state.current_loop || "plan_loop",
        to: "selection_loop",
        reason: "PilotPlan approved by user and hash locked in pilot-state.json",
        action: "approve-plan",
        user_visible: true,
        approved_by_user: true
      };
      if (!state.current_loop || state.current_loop === "plan_loop") state.current_loop = "selection_loop";
    }
    const approved = state.approved_plan_hash || null;
    const drifted = Boolean(approved && approved !== planHash);
    check("approved PilotPlan hash matches current plan", !drifted,
      drifted ? `approved=${approved} current=${planHash}` : "");
    state.current_plan_hash = planHash;
    state.plan_drift = drifted;
    if (drifted) {
      state.stage = "plan_review";
      state.last_blocker = {
        type: "plan_drift",
        message: "PilotPlan.md changed after approval; affected milestones require review.",
        current_plan_hash: planHash,
        approved_plan_hash: approved
      };
    }
    mergeMilestones(state, milestones, drifted);
    if (writeStateFlag || approvePlanFlag) writeJsonAtomic(file("pilot-state.json"), state);
  }

  let fail = 0;
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.note ? "  [" + r.note + "]" : ""}`);
    if (!r.ok) fail++;
  }
  console.log(fail === 0 ? "pilot-check: ALL PASS" : `pilot-check: ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
} catch (e) {
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.note ? "  [" + r.note + "]" : ""}`);
  }
  console.error("pilot-check.js error:", e.message);
  process.exit(1);
}
