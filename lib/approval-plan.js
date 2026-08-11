#!/usr/bin/env node
// approval-plan.js - enumerate every human decision a request needs, upfront.
//
// A VeriPilot run asks the user for a sequence of irreducible decisions: confirm
// the IR, pick the milestone granularity, approve the joint plan binding, accept
// each milestone, and sign off waivers. Discovered one at a time, they read as a
// stream of surprises. This module derives the whole list from the request's own
// artifacts, so the first gate can show the last one.
//
// Every decision carries the artifacts it binds, whether it is still open, and
// the exact command that settles it. `evidence` is the request-relative path of
// the proof artifact, except for PRD §7 waivers, whose recorded 批准来源 is the
// evidence the contract itself offers.
const fs = require("fs");
const path = require("path");

const planBinding = require("./plan-binding.js");
const irIntegrity = require("./ir-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");

const SCHEMA = "veripilot.approval_plan.v1";

const HELP = `approval-plan.js - every human decision a request needs, listed upfront
  node lib/approval-plan.js <req-dir> [--json]

Enumerates IR confirmation, milestone granularity, the joint plan approval,
per-milestone acceptance, visual deferrals, and PRD §7 不适用 waivers with their
status, bound artifacts, evidence, and the exact command that settles each one.

--json emits schema_version ${SCHEMA} for trace visualizers.`;

const APPROVE_COMMAND = "/veripilot:pilot approve";
const RESOLVED_VISUAL_DEBT = new Set(["resolved", "cleared", "runtime_screenshot_present"]);

function readJsonIfExists(reqDir, name) {
  try {
    const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, name, name);
    return loaded.exists ? loaded.value : null;
  } catch { return null; }
}
function readTextIfExists(reqDir, name) {
  try {
    const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, name, name);
    return loaded.exists ? loaded.text.replace(/^﻿/, "") : null;
  } catch { return null; }
}
function artifactNames(reqDir) {
  try {
    const found = safeArtifacts.artifactRootIfExists(reqDir);
    if (!found.exists) return [];
    return fs.readdirSync(found.root).sort();
  } catch { return []; }
}
function artifactEvidence(names, name) {
  return names.includes(name) ? `artifacts/${name}` : null;
}
function milestoneOrder(a, b) {
  const left = String(a).match(/^M(\d+)$/i);
  const right = String(b).match(/^M(\d+)$/i);
  if (left && right) return Number(left[1]) - Number(right[1]);
  return String(a).localeCompare(String(b));
}
function decision(id, gate, question, binds, status, evidence, command) {
  return { id, gate, question, binds, status, evidence, command };
}

// --- PRD §7 waivers ----------------------------------------------------------

function sectionSevenBody(prd) {
  const lines = String(prd || "").split(/\r?\n/);
  const body = [];
  let section = null;
  for (const line of lines) {
    const heading = line.match(/^#{1,6}\s*(.*)$/);
    if (heading) {
      const numbered = heading[1].match(/^§?\s*(\d+)\s*[.、．]/);
      if (numbered) section = Number(numbered[1]);
      if (section !== 7) continue;
      if (numbered && Number(numbered[1]) === 7) continue;
    }
    if (section === 7) body.push(line);
  }
  return body;
}
function waiverTitle(line) {
  const bold = line.match(/\*\*(.+?)\*\*/);
  if (bold) return bold[1].trim();
  const stripped = line.replace(/^\s*\d+\s*[.、)]\s*/, "").trim();
  const colon = stripped.search(/[:：]/);
  return (colon > 0 ? stripped.slice(0, colon) : stripped).trim().slice(0, 80);
}
function approvalSource(text) {
  const match = String(text).match(/批准来源\s*[:：]\s*([^。\r\n]+)/);
  return match ? match[1].trim() : null;
}
function parseWaivers(prd) {
  const items = [];
  let current = null;
  for (const line of sectionSevenBody(prd)) {
    const numbered = line.match(/^\s*(\d+)\s*[.、)]\s+/);
    if (numbered) {
      current = { number: Number(numbered[1]), index: items.length + 1, lines: [line] };
      items.push(current);
    } else if (current) {
      current.lines.push(line);
    } else if (line.trim()) {
      current = { number: null, index: items.length + 1, lines: [line] };
      items.push(current);
    }
  }
  return items
    .filter(item => item.lines.some(line => line.includes("不适用")))
    .map(item => ({
      id: `prd-waiver-7-${item.number === null ? `i${item.index}` : item.number}`,
      title: waiverTitle(item.lines[0]),
      approval_source: approvalSource(item.lines.join("\n"))
    }));
}

// --- decisions ---------------------------------------------------------------

function irDecision(reqDir, names) {
  const state = readJsonIfExists(reqDir, "ir-state.json");
  const status = String(state && state.confirmation_status || "").trim().toLowerCase();
  const confirmed = irIntegrity.READY_STATUSES.has(status);
  const proof = artifactEvidence(names, "gate-ir-human-confirmation.md");
  return decision(
    "ir-confirmation",
    "IR_generation_loop",
    "Does IR.md state the request you actually want built?",
    ["IR.md"],
    confirmed ? "satisfied" : "pending",
    confirmed ? proof || "ir-state.json" : null,
    APPROVE_COMMAND
  );
}

function granularityDecision(reqDir, names) {
  let record = null;
  try {
    const loaded = safeArtifacts.readArtifactFileIfExists(reqDir, "granularity-choice.json", "granularity choice");
    if (loaded.exists) record = JSON.parse(loaded.text.replace(/^﻿/, ""));
  } catch { record = null; }
  const chosen = Boolean(record)
    && record.schema_version === "veripilot.granularity_choice.v1"
    && ["coarse", "normal", "fine"].includes(String(record.selected || "").toLowerCase());
  return decision(
    "milestone-granularity",
    "plan_loop",
    "Which milestone granularity groups the SRs: coarse, normal, or fine?",
    ["SR.md", "PilotPlan.md"],
    chosen ? "satisfied" : "pending",
    chosen ? artifactEvidence(names, "granularity-choice.json") : null,
    `node lib/pilot-evidence.js granularity-choice ${reqDir} --mode user --selected <coarse|normal|fine> --confirmed-by user --reason "<why>"`
  );
}

function planApprovalDecision(reqDir, state, names) {
  const approval = state && state.plan_approval;
  const binding = planBinding.computeBinding(reqDir);
  const schema = approval && approval.schema_version;
  const planBound = Boolean(approval) && binding.plan_hash !== null && approval.plan_hash === binding.plan_hash;
  const jointBound = schema === planBinding.SCHEMA_V2
    ? approval.sr_hash === binding.sr_hash && approval.relations_hash === binding.relations_hash
    : schema === planBinding.SCHEMA_V1;
  const approved = planBound && jointBound && !(state && state.plan_drift);
  return decision(
    "plan-approval",
    "plan_loop",
    "Do you approve PilotPlan.md jointly with SR.md and relations.json at their current revision?",
    ["PilotPlan.md", "SR.md", "relations.json"],
    approved ? "satisfied" : "pending",
    approved ? artifactEvidence(names, "gate-plan-human-confirmation.md") || "pilot-state.json" : null,
    APPROVE_COMMAND
  );
}

function milestoneDecisions(state, names) {
  const milestones = state && state.milestones && typeof state.milestones === "object" && !Array.isArray(state.milestones)
    ? Object.keys(state.milestones).sort(milestoneOrder)
    : [];
  if (!milestones.length) {
    return [decision(
      "milestone-acceptance",
      "qa_loop",
      "Does each planned milestone pass its acceptance criteria on a real device?",
      ["PilotPlan.md", "PRD.md"],
      "pending",
      null,
      APPROVE_COMMAND
    )];
  }
  return milestones.map(milestone => {
    const proof = artifactEvidence(names, `milestone-${milestone.toLowerCase()}-human-confirmation.md`);
    return decision(
      `milestone-acceptance-${milestone}`,
      "qa_loop",
      `Does ${milestone} pass its acceptance criteria on a real device?`,
      ["PilotPlan.md", "PRD.md"],
      proof ? "satisfied" : "pending",
      proof,
      APPROVE_COMMAND
    );
  });
}

function visualDeferralArtifact(names, milestone) {
  const prefix = `${String(milestone).toLowerCase()}-`;
  const scoped = names.find(name => name.toLowerCase().startsWith(prefix) && /visual[-_]?deferral/i.test(name));
  return scoped || names.find(name => /^visual[-_]?deferral\./i.test(name)) || null;
}
function visualDeferralDecisions(reqDir, state, names) {
  const owed = new Set();
  const debts = state && state.visual_acceptance_debts;
  if (debts && typeof debts === "object" && !Array.isArray(debts)) {
    for (const [id, debt] of Object.entries(debts)) {
      if (!debt || typeof debt !== "object") continue;
      if (RESOLVED_VISUAL_DEBT.has(String(debt.status || "").toLowerCase())) continue;
      owed.add(String(debt.milestone || id).toUpperCase());
    }
  }
  const legacy = state && state.visual_acceptance_debt;
  if (legacy && typeof legacy === "object" && !Array.isArray(legacy)
      && !RESOLVED_VISUAL_DEBT.has(String(legacy.status || "").toLowerCase())) {
    owed.add(String(legacy.milestone || (state && state.current_milestone) || "UNSCOPED").toUpperCase());
  }
  for (const name of names) {
    const match = name.match(/^(M\d+)-visual[-_]?deferral/i);
    if (match) owed.add(match[1].toUpperCase());
  }
  return [...owed].sort(milestoneOrder).map(milestone => {
    const proof = visualDeferralArtifact(names, milestone);
    return decision(
      `visual-deferral-${milestone}`,
      "qa_loop",
      `${milestone} has no runtime visual evidence: capture a real screenshot, or approve deferring it?`,
      ["PilotPlan.md", "PRD.md"],
      proof ? "satisfied" : "pending",
      proof ? `artifacts/${proof}` : null,
      `node lib/pilot-evidence.js visual-deferral ${reqDir} --milestone ${milestone} --mode final --confirmed-by user --text "<user-approved reason>"`
    );
  });
}

function waiverDecisions(reqDir) {
  const prd = readTextIfExists(reqDir, "PRD.md");
  if (!prd) return [];
  return parseWaivers(prd).map(waiver => decision(
    waiver.id,
    "contract_loop",
    `PRD §7 declares 不适用 for "${waiver.title}". Do you approve that waiver?`,
    ["PRD.md"],
    waiver.approval_source ? "not_applicable" : "pending",
    waiver.approval_source,
    APPROVE_COMMAND
  ));
}

function build(reqDir) {
  if (!fs.existsSync(reqDir)) throw new Error(`req-dir not found: ${reqDir}`);
  const names = artifactNames(reqDir);
  const state = readJsonIfExists(reqDir, "pilot-state.json");
  const decisions = [
    irDecision(reqDir, names),
    granularityDecision(reqDir, names),
    planApprovalDecision(reqDir, state, names),
    ...waiverDecisions(reqDir),
    ...milestoneDecisions(state, names),
    ...visualDeferralDecisions(reqDir, state, names)
  ];
  const counts = { pending: 0, satisfied: 0, not_applicable: 0 };
  for (const item of decisions) counts[item.status] += 1;
  const next = decisions.find(item => item.status === "pending");
  return {
    schema_version: SCHEMA,
    generated_at: new Date().toISOString(),
    req_dir: reqDir,
    request: path.basename(path.resolve(reqDir)),
    decisions,
    counts,
    next_decision: next ? next.id : null
  };
}

module.exports = { SCHEMA, build, parseWaivers };

if (require.main === module) {
  const [, , reqDir, ...rest] = process.argv;
  if (!reqDir || reqDir === "--help" || reqDir === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  try {
    const plan = build(reqDir);
    if (rest.includes("--json")) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log(`VeriPilot Approval Plan - ${plan.request}`);
      for (const item of plan.decisions) {
        console.log(`- [${item.status}] ${item.id} (${item.gate}): ${item.question}`);
        console.log(`    binds: ${item.binds.join(", ")}`);
        console.log(`    evidence: ${item.evidence === null ? "none yet" : item.evidence}`);
        console.log(`    command: ${item.command}`);
      }
      console.log(`- pending: ${plan.counts.pending}, satisfied: ${plan.counts.satisfied}, not_applicable: ${plan.counts.not_applicable}`);
      console.log(`- next_decision: ${plan.next_decision || "none"}`);
    }
    process.exit(0);
  } catch (error) {
    console.error(`approval-plan.js error: ${error.message}`);
    process.exit(1);
  }
}
