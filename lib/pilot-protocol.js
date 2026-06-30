#!/usr/bin/env node
// pilot-protocol.js - shared user command and trace-label protocol helpers.

const LOOP_NAMES = [
  "IR_generation_loop",
  "plan_loop",
  "selection_loop",
  "contract_loop",
  "build_loop",
  "qa_loop"
];

const PHASE_TO_LOOP = {
  ir: "IR_generation_loop",
  gate: "IR_generation_loop",
  plan: "plan_loop",
  selection: "selection_loop",
  contract: "contract_loop",
  build: "build_loop",
  qa: "qa_loop"
};

function clean(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function normalizeSpaces(value) {
  return clean(value).replace(/\s+/g, " ");
}

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatPilotCommand(action, options = {}) {
  const command = clean(action);
  if (!command) throw new Error("action required");
  const includeReqId = Boolean(options.includeReqId);
  const reqId = clean(options.reqId);
  const parts = ["/veripilot:pilot", command];
  if (includeReqId && reqId) parts.push(reqId);
  if (command === "feedback") {
    const text = clean(options.feedbackText || "<feedback>");
    if (text) parts.push(text);
  } else if (command === "back") {
    const loop = clean(options.backLoop || options.loop || "build_loop");
    if (loop) parts.push(loop);
  }
  return parts.join(" ");
}

function formatUserOptions(options = {}) {
  return [
    formatPilotCommand("approve", options),
    formatPilotCommand("feedback", options),
    formatPilotCommand("back", options),
    formatPilotCommand("pause", options)
  ].join(" | ");
}

function isExplicitPilotApprove(command, reqId = null) {
  const raw = normalizeSpaces(command);
  if (!raw) return false;
  const matches = [...raw.matchAll(/(?:^|\s)\/veripilot:pilot\s+approve(?:\s+([^\s]+))?(?=\s|$)/gi)];
  if (!matches.length) return false;
  const expectedReqId = clean(reqId);
  return matches.some(match => {
    const seenReqId = clean(match[1] || "");
    return !seenReqId || !expectedReqId || seenReqId === expectedReqId;
  });
}

function normalizeTraceMilestone(value) {
  return clean(value).toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

function phaseLoopHint(label) {
  const lower = String(label || "").toLowerCase().replace(/[-\s]+/g, "_");
  if (LOOP_NAMES.map(x => x.toLowerCase()).includes(lower)) return lower;
  return PHASE_TO_LOOP[lower] || null;
}

function validateTraceMilestone(value, allowedMilestones = [], options = {}) {
  const allowGateIr = options.allowGateIr !== false;
  const milestone = normalizeTraceMilestone(value);
  const allowed = new Set((allowedMilestones || []).map(normalizeTraceMilestone).filter(Boolean));
  if (!milestone) {
    return { ok: false, milestone, reason: "milestone is required; use GATE-IR for the IR gate or Mx for a real milestone" };
  }
  if (milestone === "GATE-IR") {
    return allowGateIr
      ? { ok: true, milestone, reason: "" }
      : { ok: false, milestone, reason: "GATE-IR is only valid before real milestones exist" };
  }
  if (milestone === "M0") {
    return { ok: false, milestone, reason: "M0 is a legacy label; use GATE-IR for the IR gate or Mx for real milestones" };
  }
  const loopHint = phaseLoopHint(milestone);
  if (loopHint) {
    return {
      ok: false,
      milestone,
      reason: `${milestone} is a phase/loop label, not a milestone; use --phase ${loopHint} and --milestone GATE-IR or Mx`
    };
  }
  if (!/^M\d+$/.test(milestone)) {
    return { ok: false, milestone, reason: "milestone must be GATE-IR or Mx" };
  }
  if (allowed.size && !allowed.has(milestone)) {
    return { ok: false, milestone, reason: `${milestone} is not declared in relations/PilotPlan milestones` };
  }
  return { ok: true, milestone, reason: "" };
}

function approvalCommandHelp(reqId = null) {
  const legacy = clean(reqId) ? `; legacy explicit form also accepted: /veripilot:pilot approve ${reqId}` : "";
  return `/veripilot:pilot approve${legacy}`;
}

module.exports = {
  LOOP_NAMES,
  PHASE_TO_LOOP,
  approvalCommandHelp,
  formatPilotCommand,
  formatUserOptions,
  isExplicitPilotApprove,
  normalizeTraceMilestone,
  validateTraceMilestone
};
