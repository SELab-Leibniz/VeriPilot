#!/usr/bin/env node
// pilot-trace.js - user-visible VeriPilot trace summary.
// Exit 0 = summary printed, 1 = invalid/missing request directory.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pilotRelations = require("./pilot-relations.js");
const pilotAuto = require("./pilot-auto.js");
const pilotReview = require("./pilot-review.js");
const pilotMetrics = require("./pilot-metrics.js");
const safeArtifacts = require("./safe-artifacts.js");

const HELP = `pilot-trace.js - print user-visible VeriPilot planning/build/QA trace
  node lib/pilot-trace.js <req-dir> [--milestone M1] [--json]

Summarizes PilotPlan.md, pilot-state.json, kit-map.md, and qa-report.md so
/veripilot:pilot status/resume/gates can show visible evidence of planning decisions,
dependency checks, Kit dispatch, and review status.

--json emits a stable schema for future visualization modules.`;

const [,, reqDir, ...rest] = process.argv;
if (!reqDir || reqDir === "--help" || reqDir === "-h") {
  console.log(HELP);
  process.exit(0);
}

function file(name) { return path.join(reqDir, name); }
function exists(name) { return fs.existsSync(file(name)); }
function read(name) {
  const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, name, name);
  if (!loaded.exists) throw new Error(`${name} is missing`);
  return loaded.text.replace(/^\uFEFF/, "");
}
function hashText(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}
function readJson(name) {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, name, name);
  return loaded.exists ? loaded.value : null;
}
function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : fallback;
}
function hasFlag(name) { return rest.includes(name); }
function pickSection(text, headingPattern, nextHeadingLevel = "##") {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => headingPattern.test(line));
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (new RegExp(`^${nextHeadingLevel}\\s+`).test(lines[i])) break;
    const line = lines[i].trim();
    if (/^-{3,}$/.test(line)) continue;
    if (line) out.push(line);
    if (out.length >= 8) break;
  }
  return out;
}
function parseKitMapForSr(kitMap, sr) {
  if (!kitMap || !sr) return [];
  const lines = kitMap.split(/\r?\n/);
  const start = lines.findIndex(line => new RegExp(`^#{2,3}\\s+${sr}\\b`, "i").test(line));
  if (start < 0) return [];
  const out = [];
  for (let i = start; i < lines.length; i++) {
    if (i > start && /^#{2,3}\s+/.test(lines[i])) break;
    const line = lines[i].trim();
    const markdownField = line.match(/^-\s+\*\*([^*]+)\*\*\s*:\s*(.*)$/);
    if (/^\|/.test(line)) {
      const cells = line.split("|").map(c => c.trim()).filter(Boolean);
      const key = (cells[0] || "").replace(/\*\*/g, "");
      const isSeparator = cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c));
      if (cells.length >= 2 && !isSeparator && !/^(字段|field|å­—æ®µ)$/i.test(key)) {
        const value = cells.slice(1).join(" | ");
        out.push(`- ${sr} ${key}: ${value}`);
        if (out.length >= 8) break;
        continue;
      }
    }
    if (markdownField) {
      out.push(`- ${sr} ${markdownField[1].trim()}: ${markdownField[2].trim()}`);
      if (out.length >= 8) break;
      continue;
    }
    if (/终选 Kit|置信度|召回 Top|Recipe|冲突|需要重新召回|References|使用组件/.test(line)) {
      const cells = line.split("|").map(c => c.trim()).filter(Boolean);
      if (cells.length >= 2 && cells[0] !== "字段") {
        const key = cells[0].replace(/\*\*/g, "");
        const value = cells.slice(1).join(" | ");
        out.push(`- ${sr} ${key}: ${value}`);
      } else if (!/^\|?[-\s]+\|/.test(line)) {
        out.push(`- ${sr} ${line.replace(/\*\*/g, "")}`);
      }
    }
    if (out.length >= 8) break;
  }
  return out;
}
function parseKitDispatchForSr(kitMap, sr) {
  const entries = parseKitMapForSr(kitMap, sr);
  const fields = {};
  for (const entry of entries) {
    const m = entry.match(/^-\s+\S+\s+([^:]+):\s*(.*)$/);
    if (m) fields[m[1].trim()] = m[2].trim();
  }
  const selectedKitText = fields["终选 Kit"] || fields["selected_kits"] || fields["Kit"] || "";
  const selectedKits = selectedKitText ? selectedKitText.split(/[,+ï¼Œã€]/).map(s => s.trim()).filter(Boolean) : [];
  const reasonEntry = Object.entries(fields).find(([key]) => /reason|ç†ç”±|ç”±/.test(key));
  return {
    sr,
    confidence: fields["置信度"] || null,
    recall_top: fields["召回 Top-1"] || fields["召回 Top-1（排除）"] || null,
    recipe: fields["Recipe"] || fields["Recipe（排除）"] || null,
    conflict: fields["冲突"] || null,
    references: fields["References"] || null,
    components: fields["使用组件"] || null,
    new_recall_needed: fields["需要重新召回"] || null,
    selected_kits: selectedKits,
    reason: fields["reason"] || fields["Reason"] || Object.entries(fields).find(([key]) => key.toLowerCase().includes("reason") || key.includes("理由"))?.[1] || (reasonEntry ? reasonEntry[1] : null),
    raw: entries
  };
}
function normalizeItems(items, limit = 6) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    const text = String(item).trim().replace(/^[-*]\s*/, "");
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}
function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  const text = String(value).trim();
  if (!text || /^none|无$/i.test(text)) return [];
  return [...new Set(text.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean))];
}
function normalizeKitDispatch(item) {
  const fields = {};
  for (const raw of item.raw || []) {
    const m = String(raw).match(/^-\s+\S+\s+([^:]+):\s*(.*)$/);
    if (m) fields[m[1].trim()] = m[2].trim();
  }
  const pick = (...keys) => {
    for (const key of keys) if (fields[key]) return fields[key];
    return null;
  };
  const selectedKitText = pick("终选 Kit", "selected_kits", "Kit") || item.selected_kits.join(",");
  return {
    ...item,
    confidence: item.confidence || pick("confidence", "置信度"),
    recall_top: item.recall_top || pick("召回 Top-1", "召回 Top-1（排除）"),
    recipe: item.recipe || pick("Recipe", "Recipe（排除）"),
    conflict: item.conflict || pick("冲突"),
    components: item.components || pick("使用组件"),
    new_recall_needed: item.new_recall_needed || pick("new_recall_needed", "需要重新召回"),
    selected_kits: selectedKitText ? selectedKitText.split(/[,，、+]/).map(s => s.trim()).filter(Boolean) : [],
    reason: item.reason || pick("reason", "Reason") || Object.entries(fields).find(([key]) => key.toLowerCase().includes("reason") || key.includes("理由"))?.[1] || null
  };
}
function readTraceCalls(reqDir, name, milestone) {
  const loaded = safeArtifacts.readArtifactFileIfExists(reqDir, name, name);
  if (!loaded.exists) return [];
  return loaded.text.split(/\r?\n/).map((line, index) => ({ line, index }))
    .filter(item => item.line.trim()).map(item => {
      let record;
      try { record = JSON.parse(item.line); }
      catch { throw new Error(`${name} line ${item.index + 1} is invalid JSON`); }
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error(`${name} line ${item.index + 1} is not a JSON object`);
      }
      return record;
    })
    .filter(call => !milestone || !call.milestone || String(call.milestone).toUpperCase() === milestone);
}
function readSkillCalls(reqDir, milestone) {
  return readTraceCalls(reqDir, "skill-calls.jsonl", milestone);
}
function readAgentCalls(reqDir, milestone) {
  return readTraceCalls(reqDir, "agent-calls.jsonl", milestone);
}
function readCapabilityCalls(reqDir, milestone) {
  return readTraceCalls(reqDir, "capability-calls.jsonl", milestone);
}
function latestCapabilityCall(calls, commandName) {
  const matches = (calls || []).filter(call => String(call.command || "").toLowerCase() === String(commandName || "").toLowerCase());
  return matches.length ? matches[matches.length - 1] : null;
}
function summarizeCapabilityPreflight(calls) {
  const call = latestCapabilityCall(calls, "preflight");
  if (!call) {
    return {
      status: "not_probed",
      message: "Run capability-runner deveco.cli preflight before claiming device, emulator, screenshot, or signing gaps."
    };
  }
  const summary = call.adapter_summary && typeof call.adapter_summary === "object" ? call.adapter_summary : {};
  return {
    ...summary,
    status: summary.probe_status || (String(call.status || "").toLowerCase() === "ok" ? "probed" : "failed"),
    call_status: call.status || null,
    exit_code: call.exit_code ?? null,
    generated_at: summary.generated_at || call.generated_at || null,
    evidence: call.adapter_artifacts || []
  };
}
function groupSkillCalls(calls, keyFn) {
  const groups = {};
  for (const call of calls) {
    const key = keyFn(call) || "unspecified";
    groups[key] = groups[key] || [];
    groups[key].push(call);
  }
  return Object.keys(groups).sort().map(key => ({ key, calls: groups[key] }));
}
function buildTraceObject({ reqDir, state, plan, kitMap, qa, milestone, ms, trace, relationCheck }) {
  const relationLines = pickSection(plan, /任务关系分析|Relation Analysis/i, "###");
  const containmentLines = normalizeItems([...asArray(ms.containment_notes), ...asArray(trace.containment_notes)]);
  const orderLines = pickSection(plan, /规划顺序理由|Planning Order/i, "###");
  const relationEdges = relationCheck.graph.edges || [];
  const graphInfo = pilotRelations.milestoneInfoFromGraph(relationCheck.graph)[milestone] || {};
  const graphContains = asArray(graphInfo.contains_srs);
  const graphRequires = asArray(graphInfo.depends_on);
  const srs = graphContains.length ? graphContains : asArray(ms.srs || trace.srs);
  const stateContains = asArray(ms.contains_srs);
  const traceContains = asArray(trace.contains_srs);
  const containsSrs = graphContains.length ? graphContains : (stateContains.length ? stateContains : (traceContains.length ? traceContains : srs));
  const stateDependsOn = asArray(ms.depends_on);
  const traceDependsOn = asArray(trace.depends_on);
  const dependsOn = graphRequires.length ? graphRequires : (stateDependsOn.length ? stateDependsOn : traceDependsOn);
  const currentEdges = relationEdges.filter(e => e.from === milestone || e.to === milestone);
  const kitDispatch = srs.map(sr => normalizeKitDispatch(parseKitDispatchForSr(kitMap, sr)));
  const qaDecision = qa.match(/^Decision:\s*(.+)$/mi);
  const reviewNotes = state.review_notes || [];
  const granularity = state.plan_granularity || state.granularity || trace.granularity || "unspecified";
  const granularityReason = state.plan_granularity_reason || state.granularity_reason || trace.granularity_reason || "";
  const granularitySource = state.plan_granularity_source || state.granularity_source || trace.granularity_source || "unspecified";
  const isRecommended = state.plan_granularity_recommended ?? trace.granularity_recommended ?? null;
  const skillCalls = readSkillCalls(reqDir, milestone);
  const agentCalls = readAgentCalls(reqDir, milestone);
  const capabilityCalls = readCapabilityCalls(reqDir, milestone);
  const capabilityPreflight = summarizeCapabilityPreflight(capabilityCalls);
  const runtimeMetricRecords = pilotMetrics.readMetrics(reqDir);
  const runtimeMetrics = runtimeMetricRecords.length
    ? pilotMetrics.computeStats(runtimeMetricRecords)
    : null;
  const currentPlanHash = plan ? hashText(plan) : null;
  const approvedPlanHash = state.approved_plan_hash || null;
  const planIntegrityStatus = !plan
    ? "missing_plan"
    : !approvedPlanHash
      ? "unlocked"
      : approvedPlanHash === currentPlanHash
        ? "locked"
        : "drifted";
  const irState = readJson("ir-state.json") || {};
  const machineReviews = {
    ...(state.machine_reviews && typeof state.machine_reviews === "object" ? state.machine_reviews : {}),
    ...(irState.machine_reviews && irState.machine_reviews.IR_generation_loop ? { IR_generation_loop: irState.machine_reviews.IR_generation_loop } : {})
  };
  const machineReviewLoops = {};
  for (const loop of Object.keys(machineReviews)) {
    const status = pilotReview.PRE_BUILD_LOOPS.includes(loop)
      ? pilotReview.reviewStatus(reqDir, loop)
      : null;
    const review = machineReviews[loop] || {};
    machineReviewLoops[loop] = status ? {
      status: status.status,
      stored_status: status.stored_status,
      stale: status.stale,
      run_id: status.run_id,
      iteration: status.iteration,
      limit: status.limit,
      final_verdict: status.final_verdict,
      artifact_hash: status.reviewed_artifact_hash,
      current_artifact_hash: status.artifact_hash,
      next_action: status.next_action,
      pending_roles: status.pending_roles || [],
      unresolved_records: status.unresolved_records || [],
      verdict_rollup: status.verdict_rollup,
      agent_tasks: status.agent_tasks || {},
      records: status.records || []
    } : {
      status: review.status || "unknown",
      run_id: review.run_id || null,
      iteration: review.current_iteration || 0,
      limit: review.limit || null,
      final_verdict: review.final_verdict || null,
      artifact_hash: review.artifact_hash || null,
      next_action: review.next_action || null,
      agent_tasks: (review.iterations || []).find(item => item.iteration === review.current_iteration)?.agent_tasks || {},
      records: (review.iterations || []).find(item => item.iteration === review.current_iteration)?.records || []
    };
  }
  const currentReviewLoop = pilotReview.PRE_BUILD_LOOPS.includes(state.current_loop) ? state.current_loop : null;
  const currentMachineReview = currentReviewLoop ? pilotReview.reviewStatus(reqDir, currentReviewLoop) : null;
  return {
    schema_version: "veripilot.trace.v1",
    generated_at: new Date().toISOString(),
    request: {
      req_id: state.req_id || path.basename(reqDir),
      req_dir: reqDir,
      project: state.project || state.target_project || null
    },
    loop: {
      current: state.current_loop || "unknown",
      gate_status: state.gate_status || "unknown",
      stage: state.stage || "unknown",
      next_options: state.next_options || []
    },
    plan_integrity: {
      status: planIntegrityStatus,
      approved_plan_hash: approvedPlanHash,
      current_plan_hash: currentPlanHash,
      plan_drift: planIntegrityStatus === "drifted",
      message: planIntegrityStatus === "drifted"
        ? "PilotPlan.md changed after approval; rerun plan review or restore the approved plan before continuing."
        : null
    },
    milestone: {
      id: milestone,
      status: ms.status || "unknown",
      priority: ms.priority || trace.priority || "unspecified",
      srs,
      contains_srs: containsSrs,
      depends_on: dependsOn,
      dependencies_checked: true
    },
    relation_graph: {
      schema_version: relationCheck.graph.schema_version || pilotRelations.SCHEMA_VERSION,
      status: relationCheck.ok ? "valid" : "invalid",
      warnings: relationCheck.warnings,
      errors: relationCheck.errors,
      nodes: relationCheck.graph.nodes || [],
      edges: relationEdges,
      current_milestone_edges: currentEdges
    },
    granularity: {
      value: granularity,
      recommended: isRecommended,
      source: granularitySource,
      reason: granularityReason
    },
    relations: normalizeItems([...asArray(ms.relation_notes), ...relationLines]),
    containment: {
      srs: containsSrs,
      notes: containmentLines
    },
    planning_order: normalizeItems([...asArray(trace.planning_notes), ...orderLines]),
    kit_dispatch: {
      status: kitDispatch.length ? "present" : exists("kit-map.md") ? "missing_matching_sr" : "pending_selection",
      items: kitDispatch
    },
    skills: {
      status: skillCalls.length ? "recorded" : "not_recorded",
      calls: skillCalls,
      by_subtask: groupSkillCalls(skillCalls, call => call.subtask || call.sr),
      by_turn: groupSkillCalls(skillCalls, call => call.turn_id || (call.turn_index === null || call.turn_index === undefined ? "" : `turn-${call.turn_index}`))
    },
    agents: {
      status: agentCalls.length ? "recorded" : "not_recorded",
      calls: agentCalls,
      by_agent: groupSkillCalls(agentCalls, call => call.agent),
      by_subtask: groupSkillCalls(agentCalls, call => call.subtask || call.sr),
      by_turn: groupSkillCalls(agentCalls, call => call.turn_id || (call.turn_index === null || call.turn_index === undefined ? "" : `turn-${call.turn_index}`))
    },
    capabilities: {
      status: capabilityCalls.length ? "recorded" : "not_recorded",
      calls: capabilityCalls,
      preflight: capabilityPreflight,
      by_capability: groupSkillCalls(capabilityCalls, call => call.capability),
      by_command: groupSkillCalls(capabilityCalls, call => call.command)
    },
    qa: {
      decision: qaDecision ? qaDecision[1].trim() : "not_run",
      report: exists("qa-report.md") ? file("qa-report.md") : null
    },
    auto: pilotAuto.traceState(state, milestone),
    machine_review: {
      status: currentMachineReview ? currentMachineReview.status : (Object.keys(machineReviews).length ? "recorded" : "not_recorded"),
      current_loop_review: currentMachineReview,
      loops: machineReviewLoops
    },
    runtime_metrics: runtimeMetrics,
    review: {
      notes: reviewNotes,
      status: reviewNotes.length ? "recorded" : "not_recorded"
    },
    transition: state.last_transition || null,
    artifacts: {
      pilot_plan: exists("PilotPlan.md") ? file("PilotPlan.md") : null,
      pilot_state: exists("pilot-state.json") ? file("pilot-state.json") : null,
      kit_map: exists("kit-map.md") ? file("kit-map.md") : null,
      qa_report: exists("qa-report.md") ? file("qa-report.md") : null
    }
  };
}
function renderHuman(traceObj) {
  const lines = [];
  lines.push("VeriPilot Trace");
  lines.push(`- schema_version: ${traceObj.schema_version}`);
  lines.push(`- Request: ${traceObj.request.req_id}`);
  lines.push(`- Loop: ${traceObj.loop.current} / gate=${traceObj.loop.gate_status} / stage=${traceObj.loop.stage}`);
  lines.push(`- Plan integrity: ${traceObj.plan_integrity.status}${traceObj.plan_integrity.plan_drift ? ` / approved=${traceObj.plan_integrity.approved_plan_hash} current=${traceObj.plan_integrity.current_plan_hash}` : ""}`);
  lines.push(`- Milestone: ${traceObj.milestone.id} / status=${traceObj.milestone.status} / priority=${traceObj.milestone.priority}`);
  lines.push(`- Milestone granularity: ${traceObj.granularity.value}${traceObj.granularity.recommended === true ? " (recommended)" : ""}${traceObj.granularity.reason ? " - " + traceObj.granularity.reason : ""}`);
  lines.push(`- Milestone granularity source: ${traceObj.granularity.source}`);
  lines.push(`- Dependencies checked: ${traceObj.milestone.depends_on.length ? traceObj.milestone.depends_on.join(", ") : "none"}`);
  lines.push(`- Relation graph: ${traceObj.relation_graph.status} / edges=${traceObj.relation_graph.edges.length}`);
  lines.push(`- Auto: ${traceObj.auto.status} / run=${traceObj.auto.run_id || "none"} / end_reason=${traceObj.auto.end_reason || "none"}`);
  lines.push(`- Auto acceptance: ${traceObj.milestone.id} current=${traceObj.auto.milestone.current_auto_attempts}/${traceObj.auto.milestone.current_auto_limit || traceObj.auto.acceptance_limit_default} total=${traceObj.auto.milestone.total_attempts}`);
  lines.push(`- Machine review: ${traceObj.machine_review.status}${traceObj.machine_review.current_loop_review ? ` / loop=${traceObj.machine_review.current_loop_review.loop} / iteration=${traceObj.machine_review.current_loop_review.iteration}/${traceObj.machine_review.current_loop_review.limit}` : ""}`);
  const staleReviewLoops = Object.entries(traceObj.machine_review.loops || {})
    .filter(([, review]) => review.stale || review.status === "stale")
    .map(([loop]) => loop);
  const unresolvedReviewLoops = Object.entries(traceObj.machine_review.loops || {})
    .filter(([, review]) => review.unresolved_records && review.unresolved_records.length)
    .map(([loop, review]) => `${loop}:${review.unresolved_records.map(r => `${r.role}/${r.verdict}`).join(",")}`);
  if (staleReviewLoops.length) lines.push(`- Machine review stale loops: ${staleReviewLoops.join(", ")}`);
  if (unresolvedReviewLoops.length) lines.push(`- Machine review unresolved: ${unresolvedReviewLoops.join("; ")}`);
  if (traceObj.machine_review.current_loop_review && traceObj.machine_review.current_loop_review.agent_tasks) {
    const tasks = Object.values(traceObj.machine_review.current_loop_review.agent_tasks);
    if (tasks.length) lines.push(`- Machine review agents: ${tasks.map(t => `${t.role}=${t.agent_name}`).join(", ")}`);
  }
  if (traceObj.runtime_metrics) {
    const build = traceObj.runtime_metrics.build || {};
    const compaction = traceObj.runtime_metrics.context_compression || {};
    lines.push(`- Runtime metrics: builds=${build.count || 0}, build_ms_total=${build.total_duration_ms || 0}, compile_ms_total=${build.total_compile_duration_ms || 0}, context_compressions=${compaction.count || 0}, last_window_tokens=${compaction.last_window_tokens ?? "none"}`);
  } else {
    lines.push("- Runtime metrics: not_recorded");
  }
  if (traceObj.relation_graph.current_milestone_edges.length) {
    lines.push("- Current milestone relation edges:");
    for (const edge of traceObj.relation_graph.current_milestone_edges.slice(0, 8)) {
      lines.push(`  - ${edge.from} ${edge.type} ${edge.to} [${edge.strength}]: ${edge.reason}`);
    }
  }
  lines.push(`- Contains SR: ${traceObj.containment.srs.length ? traceObj.containment.srs.join(", ") : (traceObj.milestone.srs.length ? traceObj.milestone.srs.join(", ") : "not_recorded")}`);
  if (traceObj.containment.notes.length) {
    lines.push("- Containment trace:");
    for (const item of traceObj.containment.notes) lines.push(`  - ${item}`);
  }
  if (traceObj.relations.length) {
    lines.push("- Relation trace:");
    for (const item of traceObj.relations) lines.push(`  - ${item}`);
  }
  if (traceObj.planning_order.length) {
    lines.push("- Planning order trace:");
    for (const item of traceObj.planning_order) lines.push(`  - ${item}`);
  }
  if (traceObj.kit_dispatch.items.length) {
    lines.push("- Kit dispatch trace:");
    for (const item of traceObj.kit_dispatch.items) {
      for (const raw of item.raw.slice(0, 8)) lines.push(`  ${raw}`);
    }
  } else if (traceObj.kit_dispatch.status === "missing_matching_sr") {
    lines.push("- Kit dispatch trace: kit-map.md exists, but no matching SR dispatch section was found.");
  } else {
    lines.push("- Kit dispatch trace: pending selection_loop.");
  }
  lines.push(`- QA decision: ${traceObj.qa.decision}`);
  if (traceObj.skills.calls.length) {
    lines.push("- Skill invocation trace:");
    for (const call of traceObj.skills.calls.slice(0, 8)) {
      const owner = call.subtask || call.sr || traceObj.milestone.id;
      const turn = call.turn_id || (call.turn_index === null || call.turn_index === undefined ? "" : `turn-${call.turn_index}`);
      lines.push(`  - ${owner}${turn ? " / " + turn : ""} / ${call.phase || "unknown"} / ${call.skill}: ${call.reason || "reason not recorded"}`);
    }
  } else {
    lines.push("- Skill invocation trace: not_recorded");
  }
  if (traceObj.agents.calls.length) {
    lines.push("- Implementation agent trace:");
    for (const call of traceObj.agents.calls.slice(0, 8)) {
      const owner = call.subtask || call.sr || traceObj.milestone.id;
      const turn = call.turn_id || (call.turn_index === null || call.turn_index === undefined ? "" : `turn-${call.turn_index}`);
      lines.push(`  - ${owner}${turn ? " / " + turn : ""} / ${call.phase || "unknown"} / ${call.agent || "unknown"} / status=${call.status || "unknown"}: ${call.reason || "reason not recorded"}`);
    }
  } else {
    lines.push("- Implementation agent trace: not_recorded");
  }
  const preflight = traceObj.capabilities.preflight || { status: "not_probed" };
  if (preflight.status === "not_probed") {
    lines.push(`- External capability preflight: not_probed - ${preflight.message || "run deveco.cli preflight before reporting external capability gaps"}`);
  } else {
    const toolchain = preflight.toolchain || {};
    const signing = preflight.signing || {};
    const deviceTargets = preflight.device_targets || {};
    const statusOf = (obj) => obj && obj.status ? obj.status : "unknown";
    lines.push(`- External capability preflight: ${preflight.status} / devecocli=${statusOf(toolchain.devecocli)} / hdc=${statusOf(toolchain.hdc)} / emulator_tool=${statusOf(toolchain.emulator_tool)} / device_targets=${statusOf(deviceTargets)} / debug_signing=${statusOf(signing.debug)} / release_signing=${statusOf(signing.release)}`);
  }
  if (traceObj.capabilities.calls.length) {
    lines.push("- External capability trace:");
    for (const call of traceObj.capabilities.calls.slice(0, 8)) {
      lines.push(`  - ${call.phase || "external"} / ${call.capability || "unknown"} ${call.command || "unknown"} / status=${call.status || "unknown"} / exit=${call.exit_code ?? "unknown"}`);
    }
  } else {
    lines.push("- External capability trace: not_recorded");
  }
  lines.push(`- Independent review notes: ${traceObj.review.notes.length ? traceObj.review.notes.join(", ") : "not_recorded"}`);
  if (traceObj.transition) {
    lines.push(`- Last transition: ${traceObj.transition.from || "unknown"} -> ${traceObj.transition.to || "unknown"}; ${traceObj.transition.reason || ""}`);
  }
  return lines.join("\n");
}

try {
  if (!fs.existsSync(reqDir)) throw new Error(`req-dir not found: ${reqDir}`);
  const state = readJson("pilot-state.json") || {};
  const plan = exists("PilotPlan.md") ? read("PilotPlan.md") : "";
  const kitMap = exists("kit-map.md") ? read("kit-map.md") : "";
  const qa = exists("qa-report.md") ? read("qa-report.md") : "";
  const milestone = String(arg("--milestone", state.current_milestone || "M1")).toUpperCase();
  const ms = state.milestones && state.milestones[milestone] || {};
  const trace = state.last_planning_trace || {};
  const relationCheck = pilotRelations.validateGraph(pilotRelations.loadGraph(reqDir), reqDir);
  const traceObj = buildTraceObject({ reqDir, state, plan, kitMap, qa, milestone, ms, trace, relationCheck });

  if (hasFlag("--json")) console.log(JSON.stringify(traceObj, null, 2));
  else console.log(renderHuman(traceObj));
  process.exit(0);
} catch (e) {
  console.error("pilot-trace.js error:", e.message);
  process.exit(1);
}
