#!/usr/bin/env node
// pilot-qa.js - milestone QA summary for PilotPlan-driven workflow.
// Exit 0 = accepted or awaiting_human, 1 = rejected/tooling failure.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const pilotAuto = require("./pilot-auto.js");
const workspaceReadme = require("./workspace-readme.js");
const pilotProtocol = require("./pilot-protocol.js");

const HELP = `pilot-qa.js - VeriPilot milestone QA
  node lib/pilot-qa.js <req-dir> --project <project-dir> [--milestone M1] [--write] [--auto]

Reads PilotPlan.md, PRD.md, prd-status.md, artifacts/, and static-gate.js.
Writes qa-report.md and updates pilot-state.json when --write is present.

--auto starts or uses a running VeriPilot auto run for qa_loop, skips human
confirmation evidence, records the milestone acceptance attempt, and stops when
the current auto run reaches its acceptance limit. A previously ended auto run
is not restarted by bare --auto; start a new run explicitly with pilot-auto.js.

Decision:
  accepted       all required checks pass
  visual_deferred real runtime screenshot is explicitly deferred and tracked as debt
  rejected       missing plan/PRD/status/artifacts/static gate failure
  awaiting_human external blockers or manual verification markers are present

Exit 0 = accepted/visual_deferred/awaiting_human, 1 = rejected.`;

const [,, reqDir, ...rest] = process.argv;
if (!reqDir || reqDir === "--help" || reqDir === "-h") {
  console.log(HELP);
  process.exit(0);
}
const pIdx = rest.indexOf("--project");
const project = pIdx >= 0 ? rest[pIdx + 1] : null;
const mIdx = rest.indexOf("--milestone");
const requestedMilestone = mIdx >= 0 ? String(rest[mIdx + 1] || "").toUpperCase() : null;
const write = rest.includes("--write");
const autoArg = rest.includes("--auto");

function file(name) { return path.join(reqDir, name); }
function exists(name) { return fs.existsSync(file(name)); }
function read(name) { return fs.readFileSync(file(name), "utf8"); }
function writeAtomic(p, text) {
  fs.writeFileSync(p + ".tmp", text);
  fs.renameSync(p + ".tmp", p);
}
function writeJsonAtomic(p, obj) {
  obj.updated_at = new Date().toISOString();
  writeAtomic(p, JSON.stringify(obj, null, 2));
}
function refreshReadme(milestone) {
  try { workspaceReadme.updateReadme(reqDir, { milestone }); }
  catch {}
}
function pilotUserOptions(feedbackText, backLoop) {
  return pilotProtocol.formatUserOptions({ feedbackText, backLoop });
}
function unique(items) { return [...new Set(items)]; }
function srIds(text) { return unique([...text.matchAll(/\bSR-\d+\b/g)].map(m => m[0])); }
function parseMilestones(plan) {
  const lines = plan.split(/\r?\n/);
  const milestones = {};
  let current = null;
  for (const line of lines) {
    const m = line.match(/^###\s+(M\d+)\s*:?\s*(.*)$/i);
    if (m) {
      current = m[1].toUpperCase();
      milestones[current] = milestones[current] || { title: m[2].trim(), srs: [] };
      continue;
    }
    if (current) milestones[current].srs.push(...srIds(line));
  }
  for (const id of Object.keys(milestones)) milestones[id].srs = unique(milestones[id].srs);
  return milestones;
}
function readState() {
  const p = file("pilot-state.json");
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
}
function artifactList() {
  const dir = file("artifacts");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => fs.statSync(path.join(dir, name)).isFile());
}
function readArtifactText(name) {
  try { return fs.readFileSync(path.join(reqDir, "artifacts", name), "utf8").replace(/^\uFEFF/, ""); }
  catch { return ""; }
}
function looksFailedArtifact(name, text) {
  const body = `${name}\n${text || ""}`;
  return /COMPILE RESULT:FAIL|BUILD FAILED|hvigor ERROR|ArkTS Compiler Error|spawnSync .* EINVAL|error\s*=|exit_code\s*=\s*(?!0\b)\d+|status\s*:\s*failed|Decision:\s*rejected/i.test(body);
}
function looksSuccessfulBuildLog(name) {
  const text = readArtifactText(name);
  if (looksFailedArtifact(name, text)) return false;
  return /BUILD SUCCESS|COMPILE RESULT:SUCCESS|exit_code\s*=\s*0|hvigor|assembleHap|Finished\s+:/i.test(text);
}
function looksSuccessfulVerifyOutput(name) {
  const text = readArtifactText(name);
  if (looksFailedArtifact(name, text)) return false;
  return /verify|signature|signed|install|launch|exit\s+0|exit_code\s*=\s*0|success|pass/i.test(`${name}\n${text}`);
}
function artifactEvidence(artifacts) {
  const buildLog = artifacts.filter(name => /(build|hvigor|go|compile).*\.(log|txt)$/i.test(name));
  const verifyOutput = artifacts.filter(name => /(verify|verify-app|signature|sign).*\.(log|txt|json)$/i.test(name));
  return {
    hapArtifact: artifacts.filter(name => /\.hap$/i.test(name)),
    buildLog: buildLog.filter(looksSuccessfulBuildLog),
    invalidBuildLog: buildLog.filter(name => !looksSuccessfulBuildLog(name)),
    verifyOutput: verifyOutput.filter(looksSuccessfulVerifyOutput),
    invalidVerifyOutput: verifyOutput.filter(name => !looksSuccessfulVerifyOutput(name)),
    stageSummary: artifacts.filter(name => /(stage|phase|milestone|task).*summary.*\.(md|txt|json)$/i.test(name)),
    appScreenshot: artifacts.filter(name => /(screenshot|screen|ui).*\.(png|jpg|jpeg|webp)$/i.test(name) && !/preview/i.test(name)),
    visualDeferral: artifacts.filter(name => /(visual|runtime).*(deferral|defer|debt|manual).*\.(md|txt|json)$/i.test(name)),
    testResult: artifacts.filter(name => /(test|qa|result|report).*\.(log|txt|json|xml|md)$/i.test(name)),
    humanConfirmation: artifacts.filter(name => /(human|confirmation|confirm|answer|approval|user).*\.(md|txt|json)$/i.test(name)),
    reviewNote: artifacts.filter(name => /(review|复审|audit).*(note|notes|report|意见).*\.(md|txt|json)$/i.test(name))
  };
}
function artifactEvidenceScoped(artifacts, milestone) {
  const prefix = milestone ? `${String(milestone).toLowerCase()}-` : "";
  const milestonePrefix = milestone ? `milestone-${String(milestone).toLowerCase()}-` : "";
  const gateIrPrefix = /^GATE-IR$/i.test(String(milestone || "")) ? "gate-ir-" : "";
  const scoped = prefix
    ? artifacts.filter(name => {
        const lower = name.toLowerCase();
        return lower.startsWith(prefix)
          || lower.startsWith(milestonePrefix)
          || (gateIrPrefix && lower.startsWith(gateIrPrefix));
      })
    : artifacts;
  const evidence = artifactEvidence(scoped.length ? scoped : artifacts);
  evidence.scopedToMilestone = Boolean(prefix);
  evidence.scopePrefix = [prefix, milestonePrefix, gateIrPrefix].filter(Boolean).join(" | ");
  return evidence;
}
function readJsonlArtifact(name) {
  const p = file(path.join("artifacts", name));
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      try { return JSON.parse(line); }
      catch { return null; }
    })
    .filter(Boolean)
}
function readSkillCalls(milestone) {
  return readJsonlArtifact("skill-calls.jsonl")
    .filter(call => {
      if (!milestone) return true;
      return String(call.milestone || "").toUpperCase() === milestone;
    });
}
function readAgentCalls(milestone) {
  return readJsonlArtifact("agent-calls.jsonl")
    .filter(call => {
      if (!milestone) return true;
      return String(call.milestone || "").toUpperCase() === milestone;
    });
}
function readCapabilityCalls(milestone) {
  return readJsonlArtifact("capability-calls.jsonl")
    .filter(call => {
      if (!milestone) return true;
      return String(call.milestone || "").toUpperCase() === milestone;
    });
}
function readRelationsMilestones() {
  const p = file("relations.json");
  if (!fs.existsSync(p)) return [];
  try {
    const graph = JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
    return unique((graph.nodes || [])
      .filter(node => node && node.type === "milestone")
      .map(node => String(node.id || "").toUpperCase())
      .filter(Boolean));
  } catch {
    return [];
  }
}
function skillCallCoversSr(call, sr) {
  const haystack = [
    call.sr,
    call.subtask,
    call.reason,
    call.input,
    call.output
  ].map(value => String(value || "")).join("\n");
  return new RegExp(`\\b${sr}\\b`).test(haystack);
}
function invalidSkillCallMilestones(calls, allowedMilestones) {
  return calls.filter(call => !pilotProtocol.validateTraceMilestone(call.milestone, allowedMilestones).ok);
}
function isSuccessfulCapabilityBuild(call) {
  const phase = String(call.phase || "").toLowerCase();
  const command = String(call.command || "").toLowerCase();
  const status = String(call.status || "").toLowerCase();
  const adapterStatus = String(call.adapter_status || "").toLowerCase();
  const exitCode = Number(call.exit_code);
  return (phase === "build_loop" || command === "build")
    && (Number.isNaN(exitCode) || exitCode === 0)
    && (!status || status === "ok" || status === "available")
    && (!adapterStatus || adapterStatus === "ok" || adapterStatus === "available");
}
function formatSkillCall(call) {
  return `${call.milestone || "?"}/${call.phase || "?"}/${call.skill || "?"}${call.sr ? "/" + call.sr : ""}`;
}
function formatAgentCall(call) {
  return `${call.milestone || "?"}/${call.phase || "?"}/${call.agent || "?"}${call.sr ? "/" + call.sr : ""}/${call.status || "?"}`;
}
function formatCapabilityCall(call) {
  return `${call.milestone || "?"}/${call.phase || "?"}/${call.capability || "?"}/${call.command || "?"}/${call.status || "?"}`;
}
function statusOf(value) {
  if (!value) return "";
  if (typeof value === "string") return value.toLowerCase();
  return String(value.status || "").toLowerCase();
}
function isAvailable(value) {
  return ["available", "ok", "connected"].includes(statusOf(value));
}
function latestPreflightSummary(calls) {
  return [...calls].reverse()
    .map(call => {
      if (String(call.command || "").toLowerCase() !== "preflight") return null;
      return call.adapter_summary || call.preflight || null;
    })
    .find(Boolean) || null;
}
function hasConnectedTarget(preflight) {
  const targets = preflight && preflight.device_targets || {};
  return statusOf(targets) === "connected" || (Array.isArray(targets.targets) && targets.targets.length > 0);
}
function hasRunnableEmulator(preflight) {
  const emulators = preflight && preflight.emulators || {};
  if (!isAvailable(emulators)) return false;
  const instances = Array.isArray(emulators.instances) ? emulators.instances : [];
  return instances.some(line => {
    const text = String(line || "");
    if (!text.trim() || /^[-\s]+$/.test(text) || /Name\s+Status\s+Serial/i.test(text)) return false;
    return /\b(stopped|running)\b/i.test(text);
  });
}
function runtimeCaptureOpportunity(calls) {
  const preflight = latestPreflightSummary(calls);
  if (!preflight) return { required: false, reason: "preflight_not_recorded" };
  const toolchain = preflight.toolchain || {};
  const devecocli = isAvailable(toolchain.devecocli);
  const hdc = isAvailable(toolchain.hdc);
  const emulatorTool = isAvailable(toolchain.emulator_tool);
  if (devecocli && hdc && hasConnectedTarget(preflight)) {
    return { required: true, reason: "preflight shows devecocli, hdc, and connected device target are available" };
  }
  if (devecocli && hdc && emulatorTool && hasRunnableEmulator(preflight)) {
    return { required: true, reason: "preflight shows devecocli, hdc, emulator tool, and a runnable emulator are available" };
  }
  return { required: false, reason: "preflight did not show a connected target or runnable emulator path" };
}
function runtimeEvidenceAttemptCalls(calls) {
  const runtimeCommands = new Set(["emulator-start", "run", "screenshot", "dump-layout", "click", "click-by-layout", "unlock", "aa-start"]);
  return calls.filter(call => runtimeCommands.has(String(call.command || "").toLowerCase()));
}
function orderedMilestoneIds(milestones) {
  return Object.keys(milestones || {}).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}
function futureMilestoneIds(milestones, milestone) {
  const ordered = orderedMilestoneIds(milestones);
  const index = ordered.indexOf(String(milestone || "").toUpperCase());
  return index >= 0 ? ordered.slice(index + 1) : [];
}
function previousMilestoneViolations(milestones, milestone, state) {
  const ordered = orderedMilestoneIds(milestones);
  const index = ordered.indexOf(String(milestone || "").toUpperCase());
  if (index <= 0) return [];
  const stateMilestones = state && state.milestones || {};
  return ordered.slice(0, index)
    .map(id => ({ id, status: stateMilestones[id] && stateMilestones[id].status || "pending" }))
    .filter(item => item.status !== "accepted");
}
function acceptedAt(state, milestone) {
  const ms = state && state.milestones && state.milestones[milestone] || {};
  const acceptance = ms.acceptance || {};
  if (ms.status !== "accepted" || acceptance.last_decision !== "accepted") return null;
  const at = Date.parse(acceptance.last_attempt_at || "");
  return Number.isNaN(at) ? null : at;
}
function traceIsTooEarly(call, currentAcceptedAt) {
  if (!currentAcceptedAt) return true;
  const generatedAt = Date.parse(call.generated_at || "");
  return Number.isNaN(generatedAt) || generatedAt <= currentAcceptedAt;
}
function futureBuildTraceViolations(milestones, milestone, state) {
  const future = new Set(futureMilestoneIds(milestones, milestone));
  if (!future.size) return [];
  const currentAcceptedAt = acceptedAt(state, milestone);
  return readAgentCalls(null).filter(call => {
    const callMilestone = String(call.milestone || "").toUpperCase();
    if (!future.has(callMilestone)) return false;
    if (String(call.phase || "").toLowerCase() !== "build_loop") return false;
    return traceIsTooEarly(call, currentAcceptedAt);
  });
}
function futureCapabilityTraceViolations(milestones, milestone, state) {
  const future = new Set(futureMilestoneIds(milestones, milestone));
  if (!future.size) return [];
  const currentAcceptedAt = acceptedAt(state, milestone);
  return readCapabilityCalls(null).filter(call => {
    const callMilestone = String(call.milestone || "").toUpperCase();
    if (!future.has(callMilestone)) return false;
    return traceIsTooEarly(call, currentAcceptedAt);
  });
}
function runStaticGate(milestone) {
  if (!project) return { ok: false, output: "--project not provided" };
  if (!exists("PRD.md")) return { ok: false, output: "PRD.md missing" };
  const args = [path.join(__dirname, "static-gate.js"), reqDir, "--project", project];
  if (milestone) args.push("--milestone", milestone);
  const r = spawnSync(process.execPath, args,
    { encoding: "utf8" });
  return { ok: r.status === 0, output: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}
function runScopeGate(milestone) {
  if (!project) return { ok: false, output: "--project not provided" };
  if (!exists("PilotPlan.md")) return { ok: false, output: "PilotPlan.md missing" };
  if (!exists("PRD.md")) return { ok: false, output: "PRD.md missing" };
  const args = [path.join(__dirname, "pilot-scope.js"), reqDir, "--project", project, "--milestone", milestone];
  const r = spawnSync(process.execPath, args, { encoding: "utf8" });
  return { ok: r.status === 0, output: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}

try {
  const checks = [];
  function add(name, ok, note = "") { checks.push({ name, ok, note }); }

  add("PilotPlan.md exists", exists("PilotPlan.md"));
  add("PRD.md exists", exists("PRD.md"));
  add("prd-status.md exists", exists("prd-status.md"));

  const plan = exists("PilotPlan.md") ? read("PilotPlan.md") : "";
  const milestones = plan ? parseMilestones(plan) : {};
  const state = readState() || {};
  const milestone = requestedMilestone || (state && state.current_milestone) || Object.keys(milestones)[0] || "M1";
  const milestoneInfo = milestones[milestone] || { title: "", srs: [] };
  if (write) {
    process.once("SIGINT", () => {
      try {
        const interrupted = readState() || state || {};
        pilotAuto.stopRun(reqDir, interrupted, {
          reason: "user_interrupt",
          milestone,
          loop: "qa_loop"
        });
        pilotAuto.writeState(reqDir, interrupted);
      } catch {}
      process.exit(130);
    });
  }
  const attempt = write
    ? pilotAuto.prepareAcceptanceAttempt(reqDir, state, {
        milestone,
        loop: "qa_loop",
        autoRequested: autoArg
      })
    : { allowed: true, autoActive: autoArg || Boolean(pilotAuto.currentRun(state) && pilotAuto.currentRun(state).status === "running"), acceptance: null };
  if (write && !attempt.allowed) {
    const report = pilotAuto.blockedReport(reqDir, state, attempt);
    writeAtomic(file("qa-report.md"), report);
    state.milestones = state.milestones || {};
    state.milestones[milestone] = state.milestones[milestone] || { srs: milestoneInfo.srs };
    state.milestones[milestone].srs = milestoneInfo.srs;
    state.milestones[milestone].status = "awaiting_human";
    state.stage = "awaiting_human";
    state.current_loop = "qa_loop";
    state.gate_status = "awaiting_user";
    state.next_options = ["approve", "feedback", "back", "pause"];
    state.current_milestone = milestone;
    state.last_blocker = {
      type: "auto_acceptance_limit",
      milestone,
      message: `${milestone} reached auto QA acceptance limit (${attempt.acceptance.current_auto_attempts || 0}/${attempt.acceptance.current_auto_limit || attempt.limit})`
    };
    state.last_transition = {
      from: "qa_loop",
      to: "qa_loop",
      reason: "auto acceptance limit reached; switching to manual intervention",
      action: "stop auto",
      user_visible: true,
      approved_by_user: false
    };
    pilotAuto.writeState(reqDir, state);
    refreshReadme(milestone);
    console.log("pilot-qa: awaiting_human");
    process.exit(0);
  }
  const autoMode = Boolean(attempt.autoActive);
  add(`milestone ${milestone} exists in PilotPlan`, Boolean(milestones[milestone]));
  add(`milestone ${milestone} has SR ids`, milestoneInfo.srs.length > 0,
    "expected SR ids under milestone heading");
  const previousViolations = previousMilestoneViolations(milestones, milestone, state);
  add("previous milestones accepted", previousViolations.length === 0,
    previousViolations.length
      ? previousViolations.map(item => `${item.id}: ${item.status}`).join(", ")
      : "");

  const prdStatus = exists("prd-status.md") ? read("prd-status.md") : "";
  const missingStatus = milestoneInfo.srs.filter(id => !new RegExp(`\\b${id}\\b`).test(prdStatus));
  add("prd-status covers milestone SR ids", missingStatus.length === 0,
    missingStatus.length ? `missing ${missingStatus.join(", ")}` : "");

  const artifacts = artifactList();
  const evidence = artifactEvidenceScoped(artifacts, milestone);
  const visualDeferred = evidence.visualDeferral.length > 0 && evidence.appScreenshot.length === 0;
  const allSkillCalls = readSkillCalls(null);
  const skillCalls = readSkillCalls(milestone);
  const agentCalls = readAgentCalls(milestone);
  const relationMilestones = readRelationsMilestones();
  const allowedMilestones = unique([...Object.keys(milestones), ...relationMilestones]);
  const badSkillMilestones = invalidSkillCallMilestones(allSkillCalls, allowedMilestones);
  const buildAgentCalls = agentCalls.filter(call => String(call.phase || "").toLowerCase() === "build_loop");
  const missingBuildAgentSrs = milestoneInfo.srs.filter(sr => !buildAgentCalls.some(call => skillCallCoversSr(call, sr)));
  const capabilityCalls = readCapabilityCalls(milestone);
  const successfulBuildCapabilities = capabilityCalls.filter(isSuccessfulCapabilityBuild);
  const runtimeOpportunity = runtimeCaptureOpportunity(capabilityCalls);
  const runtimeAttemptCalls = runtimeEvidenceAttemptCalls(capabilityCalls);
  const visualDeferralRuntimeCovered = !visualDeferred
    || !runtimeOpportunity.required
    || evidence.humanConfirmation.length > 0
    || runtimeAttemptCalls.length > 0;
  add("artifacts include HAP artifact", evidence.hapArtifact.length > 0,
    "expected artifacts/*.hap");
  add("artifacts include build log", evidence.buildLog.length > 0,
    evidence.invalidBuildLog && evidence.invalidBuildLog.length
      ? `failed/invalid build log(s): ${evidence.invalidBuildLog.join(", ")}`
      : "expected successful build/hvigor/go log under artifacts/");
  add("artifacts include verify output", evidence.verifyOutput.length > 0,
    evidence.invalidVerifyOutput && evidence.invalidVerifyOutput.length
      ? `failed/invalid verify output(s): ${evidence.invalidVerifyOutput.join(", ")}`
      : "expected successful verify-app/signature output under artifacts/");
  add("artifacts include stage task summary", evidence.stageSummary.length > 0,
    "expected milestone/stage task summary under artifacts/");
  add("artifacts include app screenshot", evidence.appScreenshot.length > 0,
    "expected real device/emulator app screenshot under artifacts/");
  add("artifacts include test results", evidence.testResult.length > 0,
    "expected test/QA result output under artifacts/");
  add("artifacts include human confirmation answers", autoMode || visualDeferred || evidence.humanConfirmation.length > 0,
    autoMode ? "not required in --auto mode" : visualDeferred ? "covered by explicit visual_deferral artifact" : "expected human confirmation/approval answers under artifacts/");
  add("skill-call milestones align with relations", badSkillMilestones.length === 0,
    badSkillMilestones.length ? `invalid: ${badSkillMilestones.map(formatSkillCall).join(", ")}; use GATE-IR for IR gate and Mx only for relations milestones` : "");
  add("artifacts include skill invocation trace", skillCalls.length > 0,
    "expected artifacts/skill-calls.jsonl record for the current milestone");
  add("artifacts include build_loop implementation trace", buildAgentCalls.length > 0 && missingBuildAgentSrs.length === 0,
    missingBuildAgentSrs.length
      ? `missing build_loop agent trace for ${missingBuildAgentSrs.join(", ")}`
      : "expected artifacts/agent-calls.jsonl build_loop records for the current milestone");
  add("artifacts include external build capability trace", successfulBuildCapabilities.length > 0,
    capabilityCalls.length
      ? `no successful build capability call found: ${capabilityCalls.map(formatCapabilityCall).join(", ")}`
      : "expected artifacts/capability-calls.jsonl record from capability-runner build");
  add("visual deferral has runtime evidence attempt", visualDeferralRuntimeCovered,
    runtimeOpportunity.required
      ? `${runtimeOpportunity.reason}; run deveco.cli emulator-start/run/screenshot/dump-layout or record explicit human confirmation before deferring visual QA`
      : runtimeOpportunity.reason);

  const sg = runStaticGate(milestone);
  add("static-gate passes", sg.ok, sg.ok ? "" : sg.output.split(/\r?\n/).slice(-3).join(" | "));
  const scope = runScopeGate(milestone);
  add("milestone scope clean", scope.ok, scope.ok ? "" : scope.output.split(/\r?\n/).slice(-5).join(" | "));
  const futureTraceViolations = futureBuildTraceViolations(milestones, milestone, state);
  add("future milestone build trace order clean", futureTraceViolations.length === 0,
    futureTraceViolations.length
      ? `future milestone build trace exists before ${milestone} acceptance: ${futureTraceViolations.map(formatAgentCall).join(", ")}`
      : "");
  const futureCapabilityViolations = futureCapabilityTraceViolations(milestones, milestone, state);
  add("future milestone capability trace order clean", futureCapabilityViolations.length === 0,
    futureCapabilityViolations.length
      ? `future milestone capability trace exists before ${milestone} acceptance: ${futureCapabilityViolations.map(formatCapabilityCall).join(", ")}`
      : "");

  const blockerText = `${prdStatus}\n${sg.output}\n${scope.output}`;
  const hasExternalBlocker = /⏸|external|block|blocked|needs-manual-verify|awaiting_human/i.test(blockerText);
  const hardFailures = checks.filter(c => !c.ok);
  const effectiveFailures = visualDeferred
    ? hardFailures.filter(c => !["artifacts include app screenshot", "artifacts include human confirmation answers"].includes(c.name))
    : hardFailures;
  let decision = "accepted";
  if (effectiveFailures.length) decision = "rejected";
  else if (visualDeferred) decision = "visual_deferred";
  else if (hasExternalBlocker) decision = "awaiting_human";

  const lines = [];
  lines.push("# QA Report");
  lines.push("");
  lines.push(`Milestone: ${milestone}${milestoneInfo.title ? " - " + milestoneInfo.title : ""}`);
  lines.push(`Decision: ${decision}`);
  lines.push(`Generated At: ${new Date().toISOString()}`);
  lines.push("");
  if (write) {
    const acceptance = attempt.acceptance || pilotAuto.ensureMilestoneAcceptance(state, milestone);
    const nextAutoAttempts = attempt.autoActive ? (acceptance.current_auto_attempts || 0) + 1 : acceptance.current_auto_attempts || 0;
    const run = pilotAuto.currentRun(state);
    const limit = attempt.autoActive ? attempt.limit : acceptance.current_auto_limit || (run && run.acceptance_limit_default) || pilotAuto.DEFAULT_ACCEPTANCE_LIMIT;
    const autoWillEndReason = attempt.autoActive && decision === "awaiting_human"
      ? "awaiting_human"
      : attempt.autoActive && !["accepted", "visual_deferred"].includes(decision) && nextAutoAttempts >= limit
        ? "auto_acceptance_limit_reached"
        : null;
    lines.push("## Auto Mode");
    lines.push(`- status: ${attempt.autoActive ? (autoWillEndReason ? "ending" : "running") : "off"}`);
    lines.push(`- run: ${attempt.autoActive && run ? run.run_id : "none"}`);
    lines.push(`- current_auto_attempts: ${attempt.autoActive ? nextAutoAttempts : acceptance.current_auto_attempts || 0}/${limit}`);
    lines.push(`- total_attempts_before_this_run: ${acceptance.total_attempts || 0}`);
    lines.push(`- end_reason: ${autoWillEndReason || "none"}`);
    lines.push("");
  }
  lines.push("## Checks");
  for (const c of checks) lines.push(`- ${c.ok ? "PASS" : "FAIL"} ${c.name}${c.note ? " - " + c.note.replace(/\r?\n/g, " ") : ""}`);
  lines.push("");
  lines.push("## Milestone SRs");
  for (const id of milestoneInfo.srs) lines.push(`- ${id}`);
  lines.push("");
  lines.push("## Artifacts");
  if (artifacts.length) for (const a of artifacts) lines.push(`- artifacts/${a}`);
  else lines.push("- none");
  lines.push("");
  lines.push("## Evidence Classes");
  lines.push(`- evidence_scope: ${evidence.scopedToMilestone ? evidence.scopePrefix + "*" : "all_artifacts"}`);
  lines.push(`- hap_artifact: ${evidence.hapArtifact.length ? evidence.hapArtifact.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
  lines.push(`- build_log: ${evidence.buildLog.length ? evidence.buildLog.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
  if (evidence.invalidBuildLog && evidence.invalidBuildLog.length) lines.push(`- invalid_build_log: ${evidence.invalidBuildLog.map(a => `artifacts/${a}`).join(", ")}`);
  lines.push(`- verify_output: ${evidence.verifyOutput.length ? evidence.verifyOutput.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
  if (evidence.invalidVerifyOutput && evidence.invalidVerifyOutput.length) lines.push(`- invalid_verify_output: ${evidence.invalidVerifyOutput.map(a => `artifacts/${a}`).join(", ")}`);
  lines.push(`- stage_task_summary: ${evidence.stageSummary.length ? evidence.stageSummary.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
  lines.push(`- app_screenshot: ${evidence.appScreenshot.length ? evidence.appScreenshot.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
  lines.push(`- visual_deferral: ${evidence.visualDeferral.length ? evidence.visualDeferral.map(a => `artifacts/${a}`).join(", ") : "none"}`);
  lines.push(`- test_results: ${evidence.testResult.length ? evidence.testResult.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
  lines.push(`- human_confirmation_answers: ${autoMode ? "not_required (--auto)" : visualDeferred ? `covered_by_visual_deferral (${evidence.visualDeferral.map(a => `artifacts/${a}`).join(", ")})` : evidence.humanConfirmation.length ? evidence.humanConfirmation.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
  lines.push(`- skill_calls: ${skillCalls.length ? skillCalls.map(formatSkillCall).join(", ") : "missing"}`);
  if (badSkillMilestones.length) lines.push(`- invalid_skill_call_milestones: ${badSkillMilestones.map(formatSkillCall).join(", ")}`);
  lines.push(`- agent_calls: ${agentCalls.length ? agentCalls.map(formatAgentCall).join(", ") : "missing"}`);
  lines.push(`- build_loop_agent_calls: ${buildAgentCalls.length ? buildAgentCalls.map(formatAgentCall).join(", ") : "missing"}`);
  lines.push(`- capability_calls: ${capabilityCalls.length ? capabilityCalls.map(formatCapabilityCall).join(", ") : "missing"}`);
  lines.push(`- runtime_capture_opportunity: ${runtimeOpportunity.required ? "available" : "not_required"} (${runtimeOpportunity.reason})`);
  lines.push(`- runtime_evidence_attempts: ${runtimeAttemptCalls.length ? runtimeAttemptCalls.map(formatCapabilityCall).join(", ") : "none"}`);
  lines.push(`- future_build_trace_violations: ${futureTraceViolations.length ? futureTraceViolations.map(formatAgentCall).join(", ") : "none"}`);
  lines.push(`- future_capability_trace_violations: ${futureCapabilityViolations.length ? futureCapabilityViolations.map(formatCapabilityCall).join(", ") : "none"}`);
  lines.push(`- veripilot_review_notes: ${evidence.reviewNote.length ? evidence.reviewNote.map(a => `artifacts/${a}`).join(", ") : "optional_missing"}`);
  lines.push("- review_note_policy: optional independent review input; final decision is computed by pilot-qa.js checks.");
  if (sg.output) {
    lines.push("");
    lines.push("## Static Gate Tail");
    lines.push("```text");
    lines.push(...sg.output.split(/\r?\n/).slice(-12));
    lines.push("```");
  }
  if (scope.output) {
    lines.push("");
    lines.push("## Scope Gate Tail");
    lines.push("```text");
    lines.push(...scope.output.split(/\r?\n/).slice(-12));
    lines.push("```");
  }
  lines.push("");
  lines.push("## Next Step");
  if (decision === "accepted") {
    lines.push("- Current Stage: QA review gate (qa_loop).");
    lines.push("- Approve Next: continue to the next milestone, or mark the request done if this was the last milestone.");
    lines.push(`- User Options: ${pilotUserOptions("<dispute QA result>", "build_loop")}`);
  } else if (decision === "visual_deferred") {
    lines.push("- Current Stage: QA review gate with visual debt (qa_loop).");
    lines.push("- Reason: runtime screenshot is intentionally deferred to final manual DevEco Studio acceptance.");
    lines.push("- Approve Next: continue to the next milestone while preserving final visual acceptance debt.");
    lines.push("- Final Required Action: open the APP in DevEco Studio/device, capture runtime screenshots, and archive them with pilot-evidence.js screenshot before final completion.");
    lines.push(`- User Options: ${pilotUserOptions("<provide screenshot now or change acceptance>", "build_loop")}`);
  } else if (decision === "awaiting_human") {
    lines.push("- Current Stage: QA manual gate (qa_loop).");
    lines.push("- Reason: external or manual verification items require a human decision.");
    lines.push("- Approve Next: rerun QA after the external/manual item is resolved.");
    lines.push(`- User Options: ${pilotUserOptions("<manual result or changed acceptance>", "build_loop")}`);
  } else {
    lines.push("- Current Stage: QA rejected gate (qa_loop).");
    lines.push("- Rollback: qa_loop -> build_loop.");
    lines.push(`- Reason: ${effectiveFailures.map(c => c.name).join("; ") || "QA checks failed."}`);
    lines.push("- Minimal Fix: preserve the approved acceptance criteria, fix the failed checks, rebuild/verify, then rerun QA.");
    if (write && attempt.autoActive && attempt.acceptance && ((attempt.acceptance.current_auto_attempts || 0) + 1) >= attempt.limit) {
      lines.push("- Auto: this run reaches the milestone auto acceptance limit; auto will stop and require manual intervention.");
    }
    lines.push(`- User Options: ${pilotUserOptions("<change acceptance or plan>", "contract_loop")}`);
  }

  const report = lines.join("\n") + "\n";
  if (write) writeAtomic(file("qa-report.md"), report);
  else console.log(report);

  if (write) {
    const nextState = state || {
      flow: "pilot-v1",
      stage: "qa",
      current_milestone: milestone,
      approved_plan_hash: null,
      approved_prd_hash: null,
      milestones: {},
      last_blocker: null,
      updated_at: null
    };
    nextState.milestones = nextState.milestones || {};
    nextState.milestones[milestone] = nextState.milestones[milestone] || { srs: milestoneInfo.srs };
    nextState.milestones[milestone].srs = milestoneInfo.srs;
    nextState.milestones[milestone].status = (decision === "accepted" || decision === "visual_deferred") ? "accepted" : decision === "awaiting_human" ? "awaiting_human" : "qa_failed";
    nextState.milestones[milestone].visual_acceptance = evidence.appScreenshot.length ? "runtime_screenshot_present" : visualDeferred ? "deferred_to_final_manual_acceptance" : "none";
    nextState.stage = decision === "accepted" ? "qa_accepted" : decision;
    nextState.current_loop = "qa_loop";
    nextState.gate_status = decision === "accepted" ? "ready_to_advance" : decision === "visual_deferred" ? "ready_to_advance_with_visual_debt" : "awaiting_user";
    nextState.last_user_action = null;
    nextState.next_options = ["approve", "feedback", "back", "pause"];
    nextState.last_transition = {
      from: "build_loop",
      to: "qa_loop",
      reason: "milestone build artifacts are ready for QA",
      action: "run pilot-qa",
      user_visible: true,
      approved_by_user: true
    };
    nextState.current_milestone = milestone;
    nextState.last_blocker = (decision === "accepted" || decision === "visual_deferred") ? null : {
      type: decision,
      message: effectiveFailures.map(c => c.name).join("; ") || "External/manual verification required."
    };
    nextState.visual_acceptance_debt = visualDeferred ? {
      milestone,
      status: "deferred_to_final_manual_acceptance",
      evidence: evidence.visualDeferral.map(a => `artifacts/${a}`),
      required_final_action: "Capture real DevEco Studio/device runtime screenshot and archive it with pilot-evidence.js screenshot before final completion."
    } : null;
    nextState.review_notes = evidence.reviewNote.map(a => `artifacts/${a}`);
    nextState.rollback = decision === "rejected" ? {
      from_loop: "qa_loop",
      to_loop: "build_loop",
      reason: effectiveFailures.map(c => c.name).join("; ") || "QA checks failed.",
      affected_milestones: [milestone],
      affected_files: ["PRD.md", "prd-status.md"],
      preserved_artifacts: artifacts.map(a => `artifacts/${a}`)
    } : null;
    const autoRecord = pilotAuto.recordAcceptanceAttempt(reqDir, nextState, {
      milestone,
      loop: "qa_loop",
      autoActive: attempt.autoActive,
      decision,
      qaReport: "qa-report.md"
    });
    if (autoRecord.autoEnded) {
      nextState.stage = "awaiting_human";
      nextState.gate_status = "awaiting_user";
      nextState.next_options = ["approve", "feedback", "back", "pause"];
      if (autoRecord.endReason === "auto_acceptance_limit_reached") {
        nextState.milestones[milestone].status = "awaiting_human";
      }
      nextState.last_blocker = {
        type: autoRecord.endReason,
        milestone,
        message: autoRecord.endReason === "auto_acceptance_limit_reached"
          ? `${milestone} reached auto QA acceptance limit (${autoRecord.acceptance.current_auto_attempts}/${autoRecord.acceptance.current_auto_limit})`
          : "QA requires human intervention; auto mode stopped."
      };
      nextState.last_transition = {
        from: "qa_loop",
        to: "qa_loop",
        reason: `auto stopped: ${autoRecord.endReason}`,
        action: "stop auto",
        user_visible: true,
        approved_by_user: false
      };
    }
    writeJsonAtomic(file("pilot-state.json"), nextState);
    refreshReadme(milestone);
  }

  console.log(`pilot-qa: ${decision}`);
  process.exit(decision === "rejected" ? 1 : 0);
} catch (e) {
  console.error("pilot-qa.js error:", e.message);
  process.exit(1);
}
