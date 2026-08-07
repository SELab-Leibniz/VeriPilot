#!/usr/bin/env node
// ir-integrity.js - shared structural and confirmation checks for IR.md.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const pilotProtocol = require("./pilot-protocol.js");
const autoRunIntegrity = require("./auto-run-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");

const SCHEMA = "veripilot.ir_state.v1";
const READY_STATUSES = new Set(["confirmed", "auto_confirmed"]);
const VALID_STATUSES = new Set(["draft", "needs_clarification", "confirmed", "auto_confirmed", "needs_review"]);
const REQUIRED_SECTIONS = [
  ["title", /^#(?!#)\s+\S+/mi],
  ["product-overview", /^(?:Product Overview|产品概述|產品概述)(?:\s|$|[:：-])/i],
  ["roles-and-permissions", /^(?:User Roles|Roles|用户角色|用戶角色)(?:\s|$|[:：-])/i],
  ["functional-requirements", /^(?:Functional Requirements|User Journeys|功能需求|用户旅程|用戶旅程)(?:\s|$|[:：-])/i],
  ["information-architecture", /^(?:Information Architecture|信息架构|資訊架構|页面结构|頁面結構)(?:\s|$|[:：-])/i],
  ["data-and-interfaces", /^(?:Data(?: and Interfaces)?|Interfaces|数据(?:与接口)?|資料(?:與接口)?|接口)(?:\s|$|[:：-])/i],
  ["permission-matrix", /^(?:Permission Matrix|权限矩阵|權限矩陣)(?:\s|$|[:：-])/i],
  ["external-configuration", /^(?:External Configuration|Prerequisites|前置依赖|外部配置)(?:\s|$|[:：-])/i],
  ["non-functional-requirements", /^(?:Non-Functional Requirements|Non-Functional|非功能需求|非功能)(?:\s|$|[:：-])/i],
  ["acceptance-criteria", /^(?:Acceptance Criteria|Acceptance|验收标准|驗收標準|验收|驗收)(?:\s|$|[:：-])/i],
  ["technical-notes", /^(?:Technical Notes|Technical|Implementation|技术实现|技術實現)(?:\s|$|[:：-])/i],
  ["change-log", /^(?:Change Log|变更记录|變更記錄)(?:\s|$|[:：-])/i]
];

function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function validateIr(ir) {
  const text = String(ir || "").replace(/^\uFEFF/, "");
  const missing = [];
  const incomplete = [];
  const title = text.match(/^#(?!#)\s+(.+?)\s*$/m);
  const placeholder = value => {
    const normalized = String(value || "")
      .replace(/<!--[^]*?-->/g, " ")
      .replace(/\{\{[^]*?\}\}|<[^>]+>/g, " ")
      .replace(/[`*_#>|\[\]()-]/g, " ")
      .replace(/\s+/g, " ").trim();
    return !normalized || /^(?:tbd|todo|pending|unknown|n\/?a|not specified|to be determined|待定|暂无|暫無|未知)$/i.test(normalized);
  };
  if (!title) missing.push("title");
  else if (placeholder(title[1])) incomplete.push("title");

  const headings = [...text.matchAll(/^##(?!#)\s+(.+?)\s*$/gm)].map((match, index, all) => ({
    heading: match[1].trim(),
    index: match.index,
    bodyStart: match.index + match[0].length,
    bodyEnd: index + 1 < all.length ? all[index + 1].index : text.length
  }));
  const used = new Set();
  const allowExplicitNone = new Set(["permission-matrix", "external-configuration"]);
  const chapterText = heading => heading.replace(/^\d+[.、]?\s*/, "");
  for (const [name, matcher] of REQUIRED_SECTIONS.slice(1)) {
    const index = headings.findIndex((heading, candidate) => !used.has(candidate) && matcher.test(chapterText(heading.heading)));
    if (index < 0) {
      missing.push(name);
      continue;
    }
    used.add(index);
    const body = text.slice(headings[index].bodyStart, headings[index].bodyEnd).trim();
    const noneValue = body.replace(/^[>\s*-]+/, "").replace(/[`*_]/g, "").trim();
    const explicitNone = /^(?:none|no(?:ne)?|n\/?a|not applicable|无|無|没有|沒有)[.!。]?$/i.test(noneValue);
    if (placeholder(body) || (explicitNone && !allowExplicitNone.has(name))) incomplete.push(name);
  }
  return { ok: missing.length === 0 && incomplete.length === 0, missing: [...missing, ...incomplete.map(name => `${name} (empty or placeholder)`)], incomplete };
}
function readFields(text) {
  const fields = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z][A-Za-z ]+):\s*(.*?)\s*$/);
    if (match) fields[match[1].toLowerCase()] = match[2];
  }
  return fields;
}
function inspectGate(reqDir) {
  const stateFile = path.join(reqDir, "ir-state.json");
  let loadedState;
  try {
    loadedState = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, "ir-state.json", "authoritative IR state");
  } catch (error) {
    return { exists: fs.existsSync(stateFile), ok: false, reason: error.message };
  }
  if (!loadedState.exists) return { exists: false, ok: false, reason: "ir-state.json is missing" };
  const state = loadedState.value;
  if (!state || state.schema_version !== SCHEMA) {
    return { exists: true, ok: false, reason: `ir-state.json schema_version must be ${SCHEMA}` };
  }
  const status = String(state.confirmation_status || "").trim().toLowerCase();
  if (!READY_STATUSES.has(status)) {
    return { exists: true, ok: false, reason: `IR confirmation_status is ${status || "missing"}` };
  }
  let loadedIr;
  try { loadedIr = safeArtifacts.readRequestRootFileIfExists(reqDir, "IR.md", "IR.md"); }
  catch (error) { return { exists: true, ok: false, reason: error.message }; }
  if (!loadedIr.exists) return { exists: true, ok: false, reason: "IR.md is missing or unsafe" };
  const ir = loadedIr.text.replace(/^\uFEFF/, "");
  const validation = validateIr(ir);
  if (!validation.ok) {
    return { exists: true, ok: false, reason: `IR.md is structurally incomplete: ${validation.missing.join(", ")}` };
  }
  const currentHash = hashText(ir);
  if (!state.current_ir_hash || state.current_ir_hash !== currentHash
      || !state.confirmed_ir_hash || state.confirmed_ir_hash !== currentHash) {
    return { exists: true, ok: false, reason: "IR.md hash does not match its confirmed/current IR hashes" };
  }
  if (String(state.current_loop || "").toLowerCase() !== "plan_loop"
      || String(state.gate_status || "").toLowerCase() !== "approved") {
    return { exists: true, ok: false, reason: "IR confirmation state is not at the approved plan_loop gate" };
  }
  if (!state.confirmed_at || !Number.isFinite(Date.parse(state.confirmed_at)) || !String(state.confirmed_by || "").trim()) {
    return { exists: true, ok: false, reason: "IR confirmation has no valid actor/timestamp proof" };
  }
  if (status === "auto_confirmed") {
    let loadedPilotState;
    try {
      loadedPilotState = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, "pilot-state.json", "authoritative pilot state");
    } catch (error) {
      return { exists: true, ok: false, reason: error.message };
    }
    const pilotState = loadedPilotState.exists ? loadedPilotState.value : null;
    const run = pilotState && pilotState.veripilot_auto;
    const provenance = autoRunIntegrity.inspectAction(reqDir, run, state.confirmed_at, {
      expectedRunId: state.auto_run_id,
      expectedStartedAt: state.auto_started_at
    });
    if (String(state.mode || "").toLowerCase() !== "auto"
        || String(state.approval_mode || "").toLowerCase() !== "auto"
        || !state.auto_run_id || !state.auto_started_at || !Number.isFinite(Date.parse(state.auto_started_at))
        || !provenance.ok) {
      return { exists: true, ok: false, reason: `auto-confirmed IR is not bound to its auto-mode run interval${provenance.ok ? "" : `: ${provenance.reason}`}` };
    }
  } else {
    const command = String(state.approval_command || "");
    if (String(state.approval_mode || "").toLowerCase() !== "human"
        || !pilotProtocol.isExplicitPilotApprove(command, path.basename(path.resolve(reqDir)))) {
      return { exists: true, ok: false, reason: "confirmed IR has no valid explicit approval command" };
    }
    let loadedProof;
    try {
      loadedProof = safeArtifacts.readArtifactFileIfExists(
        reqDir,
        "gate-ir-human-confirmation.md",
        "IR human confirmation artifact"
      );
    } catch (error) {
      return { exists: true, ok: false, reason: error.message };
    }
    if (!loadedProof.exists) return { exists: true, ok: false, reason: "IR human confirmation artifact is missing or unsafe" };
    const fields = readFields(loadedProof.text.replace(/^\uFEFF/, ""));
    if (String(fields.action || "").toLowerCase() !== "approve"
        || fields.request !== path.basename(path.resolve(reqDir))
        || fields["ir hash"] !== currentHash
        || fields["approved at"] !== state.confirmed_at
        || fields.actor !== String(state.confirmed_by)
        || fields["approval command"] !== command) {
      return { exists: true, ok: false, reason: "IR human confirmation artifact does not match ir-state.json" };
    }
  }
  return { exists: true, ok: true, state, current_hash: currentHash };
}

module.exports = { SCHEMA, READY_STATUSES, VALID_STATUSES, REQUIRED_SECTIONS, hashText, validateIr, inspectGate };
