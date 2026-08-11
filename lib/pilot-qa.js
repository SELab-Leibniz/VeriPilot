#!/usr/bin/env node
// pilot-qa.js - milestone QA summary for PilotPlan-driven workflow.
// Exit 0 = accepted or awaiting_human, 1 = rejected/tooling failure.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const pilotAuto = require("./pilot-auto.js");
const pilotRelations = require("./pilot-relations.js");
const kitMapIntegrity = require("./kit-map-integrity.js");
const projectRevision = require("./project-revision.js");
const qaBinding = require("./qa-binding.js");
const gateConsume = require("./gate-consume.js");
const journeyRunner = require("./journey-runner.js");
const binaryEvidence = require("./binary-evidence.js");
const workspaceReadme = require("./workspace-readme.js");
const pilotProtocol = require("./pilot-protocol.js");
const approvalIntegrity = require("./approval-integrity.js");
const workflowIntegrity = require("./workflow-integrity.js");
const statusIntegrity = require("./status-integrity.js");
const traceIntegrity = require("./trace-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");
const buildIntegrity = require("./build-integrity.js");
const uiAssertionIntegrity = require("./ui-assertion-integrity.js");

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
const requestSnapshots = new Map();
const artifactSnapshots = new Map();

function file(name) { return path.join(reqDir, name); }
function exists(name) { return fs.existsSync(file(name)); }
function read(name) {
  if (requestSnapshots.has(name)) {
    const cached = requestSnapshots.get(name);
    if (!cached) throw new Error(`${name} is missing`);
    return cached.text;
  }
  const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, name, name);
  requestSnapshots.set(name, loaded.exists ? loaded : null);
  if (!loaded.exists) throw new Error(`${name} is missing`);
  return loaded.text;
}
function writeAtomic(p, text) {
  safeArtifacts.writeFileAtomic(p, text);
}
function writeJsonAtomic(p, obj, expectedSnapshot = undefined, label = "JSON state") {
  obj.updated_at = new Date().toISOString();
  const text = JSON.stringify(obj, null, 2);
  if (expectedSnapshot === undefined) writeAtomic(p, text);
  else safeArtifacts.writeFileAtomicIfUnchanged(p, text, expectedSnapshot, label);
}
function refreshReadme(milestone) {
  try { workspaceReadme.updateReadme(reqDir, { milestone }); }
  catch {}
}
function pilotUserOptions(feedbackText, backLoop) {
  return pilotProtocol.formatUserOptions({ feedbackText, backLoop });
}
function unique(items) { return [...new Set(items)]; }
function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function hashBuffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}
function safeArtifactSnapshot(name) {
  if (!name || path.basename(name) !== name) return null;
  if (artifactSnapshots.has(name)) return artifactSnapshots.get(name);
  try {
    const loaded = safeArtifacts.readArtifactFileIfExists(reqDir, name, name);
    const snapshot = loaded.exists ? loaded : null;
    artifactSnapshots.set(name, snapshot);
    return snapshot;
  } catch {
    artifactSnapshots.set(name, null);
    return null;
  }
}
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
    if (/^##(?:\s|$)/.test(line)) {
      current = null;
      continue;
    }
    if (current) milestones[current].srs.push(...srIds(line));
  }
  for (const id of Object.keys(milestones)) milestones[id].srs = unique(milestones[id].srs);
  return milestones;
}
function readStateSnapshot() {
  return safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "pilot-state.json",
    "authoritative pilot state"
  );
}
function artifactList() {
  try {
    const artifacts = safeArtifacts.artifactRootIfExists(reqDir);
    if (!artifacts.exists) return [];
    return fs.readdirSync(artifacts.root, { withFileTypes: true }).filter(entry => {
      if (!entry.isFile() || entry.isSymbolicLink()) return false;
      try { return Number(fs.lstatSync(path.join(artifacts.root, entry.name)).nlink) === 1; }
      catch { return false; }
    }).map(entry => entry.name);
  }
  catch { return []; }
}
function readArtifactText(name) {
  const snapshot = safeArtifactSnapshot(name);
  return snapshot ? snapshot.text.replace(/^\uFEFF/, "") : "";
}
function looksFailedArtifact(name, text) {
  const body = `${name}\n${text || ""}`;
  if (/COMPILE RESULT\s*:\s*FAIL|BUILD FAILED|hvigor ERROR|ArkTS Compiler Error|spawnSync .* EINVAL|error\s*=|exit(?:_code|\s+code)?\s*[=:]\s*(?!0\b)\d+|status\s*:\s*failed|Decision:\s*rejected|\b(?:not|never|cannot|can't|unable\s+to)\s+(?:(?:yet|currently)\s+)?(?:pass(?:ed)?|verified|successful?|implemented|complete(?:d)?|ok)\b|\bunsuccessful\b/i.test(body)) return true;
  return String(text || "").split(/\r?\n/).some(line => {
    const value = line.trim();
    if (!value || /^(?:0|no)\s+(?:errors?|fail(?:ed|ures?))\b/i.test(value)) return false;
    return /^(?:\[[^\]]+\]\s*)?(?:error|fatal|panic|exception)\b/i.test(value)
      || /\b(?:errors?|fail(?:ed|ures?))\s*[:=]\s*[1-9]\d*\b/i.test(value)
      || /\b[1-9]\d*\s+(?:errors?|failures?|tests?\s+failed)\b/i.test(value)
      || /\b(?:build|compile|compiler|verification|signature|package|tests?)\b[^\n]*\b(?:crashed|error|failed|invalid|rejected)\b/i.test(value)
      || /\b(?:result|status|decision)\s*[:=]\s*(?:fail(?:ed)?|error|rejected|blocked)\b/i.test(value);
  });
}
function looksSuccessfulBuildLog(name) {
  const text = readArtifactText(name);
  if (looksFailedArtifact(name, text)) return false;
  return /BUILD SUCCESS|COMPILE RESULT:SUCCESS|exit_code\s*=\s*0|hvigor|assembleHap|Finished\s+:/i.test(text);
}
function looksSuccessfulVerifyOutput(name) {
  const text = readArtifactText(name);
  if (looksFailedArtifact(name, text)) return false;
  return /\bverify(?:-app)?\b[^\n]*(?:success|pass|exit(?:_code|\s+code)?\s*[=:]?\s*0)|signature[^\n]*(?:valid|verified|success|pass)|(?:install|launch)[^\n]*(?:success|pass)|(?:verify(?:-app)?|signature|install|launch)[^\n]*exit(?:_code|\s+code)?\s*[=:]?\s*0|(?:command\s*:\s*)?devecocli\s+run\b[\s\S]*?exit(?:_code|\s+code)?\s*[=:]\s*0/i.test(text);
}
function looksSuccessfulInstallOutput(name) {
  const text = readArtifactText(name);
  if (looksFailedArtifact(name, text)) return false;
  return /(?:install(?:ation)?|device accepted|launch(?:ed)?|aa\s+start)[^\n]*(?:success|pass(?:ed)?|accepted|exit(?:_code)?\s*[=:]?\s*0)|(?:command\s*:\s*)?devecocli\s+run[^\n]*(?:$|\n)[\s\S]*?exit(?:\s+code|_code)?\s*[=:]\s*0/i.test(text);
}
function looksSuccessfulTestResult(name) {
  const text = readArtifactText(name);
  if (looksFailedArtifact(name, text)) return false;
  return /(?:^|[\r\n|:])\s*(?:pass(?:ed)?|success(?:ful)?|ok)\s*(?:$|[\r\n|])|\btests?\s+pass(?:ed)?\b|exit(?:_code|\s+code)?\s*[=:]?\s*0\b|\b0\s+(?:failed|failures?)\b/i.test(text);
}
function artifactFileKind(name) {
  const artifact = safeArtifactSnapshot(name);
  if (!artifact) return "unknown";
  try {
    const data = artifact.buffer.subarray(0, 12);
    if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b
        && [[0x03, 0x04], [0x05, 0x06], [0x07, 0x08]].some(pair => data[2] === pair[0] && data[3] === pair[1])) return "zip";
    if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpeg";
    if (data.length >= 12 && data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  } catch {}
  return "unknown";
}
function validHapArtifact(name) {
  const artifact = safeArtifactSnapshot(name);
  return Boolean(artifact && binaryEvidence.inspectEvidenceBuffer(artifact.buffer, "hap_artifact", artifact.file).ok);
}
function validScreenshotArtifact(name) {
  if (/preview/i.test(name)) return false;
  const artifact = safeArtifactSnapshot(name);
  return Boolean(artifact && binaryEvidence.inspectEvidenceBuffer(artifact.buffer, "app_screenshot", artifact.file).ok);
}
function artifactEvidence(artifacts) {
  const buildLog = artifacts.filter(name => /(build|hvigor|go|compile).*\.(log|txt)$/i.test(name));
  const verifyOutput = artifacts.filter(name => /(verify|verify-app|signature|sign).*\.(log|txt|json)$/i.test(name));
  const hapCandidates = artifacts.filter(name => /\.hap$/i.test(name));
  const screenshotCandidates = artifacts.filter(name => /(screenshot|screen|ui).*\.(png|jpg|jpeg)$/i.test(name) && !/preview/i.test(name));
  return {
    hapArtifact: hapCandidates.filter(validHapArtifact),
    invalidHapArtifact: hapCandidates.filter(name => !validHapArtifact(name)),
    buildLog: buildLog.filter(looksSuccessfulBuildLog),
    invalidBuildLog: buildLog.filter(name => !looksSuccessfulBuildLog(name)),
    verifyOutput: verifyOutput.filter(looksSuccessfulVerifyOutput),
    installOutput: verifyOutput.filter(looksSuccessfulInstallOutput),
    invalidVerifyOutput: verifyOutput.filter(name => !looksSuccessfulVerifyOutput(name)),
    stageSummary: artifacts.filter(name => /(stage|phase|milestone|task).*summary.*\.(md|txt|json)$/i.test(name)),
    appScreenshot: screenshotCandidates.filter(validScreenshotArtifact),
    invalidAppScreenshot: screenshotCandidates.filter(name => !validScreenshotArtifact(name)),
    visualDeferral: artifacts.filter(name => /(visual|runtime).*(deferral|defer|debt|manual).*\.(md|txt|json)$/i.test(name)),
    testResult: artifacts.filter(name => /(test|qa|result|report).*\.(log|txt|json|xml|md)$/i.test(name)
      && looksSuccessfulTestResult(name)),
    humanConfirmation: artifacts.filter(name => /(human|confirmation|confirm|answer|approval|user).*\.(md|txt|json)$/i.test(name)),
    reviewNote: artifacts.filter(name => /(review|复审|audit).*(note|notes|report|意见).*\.(md|txt|json)$/i.test(name))
  };
}
function artifactEvidenceScoped(artifacts, milestone) {
  const prefix = milestone ? `${String(milestone).toLowerCase()}-` : "";
  const milestonePrefix = milestone ? `milestone-${String(milestone).toLowerCase()}-` : "";
  const gateIrPrefix = /^GATE-IR$/i.test(String(milestone || "")) ? "gate-ir-" : "";
  const scoped = (prefix
    ? artifacts.filter(name => {
        const lower = name.toLowerCase();
        return lower.startsWith(prefix)
          || lower.startsWith(milestonePrefix)
          || (gateIrPrefix && lower.startsWith(gateIrPrefix));
      })
    : artifacts).filter(name => Boolean(safeArtifactSnapshot(name)));
  // A milestone with no scoped files has no evidence. Falling back to the
  // complete artifact directory lets one milestone reuse another's proof.
  const evidence = artifactEvidence(scoped);
  evidence.scopedToMilestone = Boolean(prefix);
  evidence.scopePrefix = [prefix, milestonePrefix, gateIrPrefix].filter(Boolean).join(" | ");
  return evidence;
}
function humanEvidenceIsCurrent(name, binding, options = {}) {
  const text = readArtifactText(name);
  if (!text || !binding.approvedPlanHash || !binding.prdHash) return false;
  const field = label => {
    const match = text.match(new RegExp(`^${label}:\\s*(.+?)\\s*$`, "mi"));
    return match ? match[1].trim() : "";
  };
  if (field("Action").toLowerCase() !== "approve") return false;
  if (field("Confirmed By").toLowerCase() !== "user") return false;
  if (field("Approved Plan Hash") !== binding.approvedPlanHash) return false;
  if (field("PRD Hash") !== binding.prdHash) return false;
  if (!binding.project || !canonicalSamePath(field("Project"), binding.project)) return false;
  if (field("Project Source Hash") !== binding.projectSourceHash) return false;
  if (field("Project Source Algorithm") !== "sha256-path-content-v1") return false;
  if (options.deferral && field("Mode") !== "final_manual_runtime_acceptance") return false;
  if (!options.deferral) {
    if (!binding.latestBuildRunId || field("Latest Build Run ID") !== binding.latestBuildRunId) return false;
    const recordedBuildEvidence = field("Latest Build Evidence Hashes").split(/\s*,\s*/).filter(Boolean).sort();
    if (!binding.latestBuildEvidenceHashes || !binding.latestBuildEvidenceHashes.length
        || JSON.stringify(recordedBuildEvidence) !== JSON.stringify([...binding.latestBuildEvidenceHashes].sort())) return false;
  }
  const expectedScreenshots = options.deferral ? ["none"] : (binding.screenshotHashes || []);
  const recordedScreenshots = field("Screenshot Hashes").split(/\s*,\s*/).filter(Boolean).sort();
  if (!expectedScreenshots.length || JSON.stringify(recordedScreenshots) !== JSON.stringify([...expectedScreenshots].sort())) return false;
  const prose = text.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("#") && !/^(?:Generated At|Action|Confirmed By|Approved Plan Hash|PRD Hash|Project|Project Source Hash|Project Source Algorithm|Latest Build Run ID|Latest Build Evidence Hashes|Screenshot Hashes|Mode):/i.test(line));
  return prose.some(line => line.length >= 3 && !/^(?:none|n\/?a|unknown|no\b.*\bprovided\.?)$/i.test(line));
}
function readJsonlArtifact(name) {
  const artifact = safeArtifactSnapshot(name);
  if (!artifact) return [];
  return artifact.text
    .split(/\r?\n/)
    .map((line, index) => ({ line, index }))
    .filter(item => item.line.trim())
    .map(item => {
      let record;
      try { record = JSON.parse(item.line); }
      catch { throw new Error(`${name} line ${item.index + 1} is invalid JSON`); }
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error(`${name} line ${item.index + 1} is not a JSON object`);
      }
      return record;
    })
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
function readEvidenceProvenance(milestone) {
  return readJsonlArtifact("evidence-provenance.jsonl").filter(record =>
    String(record.milestone || "").toUpperCase() === String(milestone || "").toUpperCase());
}
function provenanceCovers(record, type, name, binding) {
  if (!record || record.schema_version !== "veripilot.evidence_provenance.v1"
      || record.type !== type || record.destination !== `artifacts/${name}`
      || !/^[a-f0-9]{64}$/i.test(String(record.sha256 || ""))
      || !canonicalSamePath(record.project, binding.project)) return false;
  const artifact = safeArtifactSnapshot(name);
  if (!artifact || hashBuffer(artifact.buffer) !== record.sha256) return false;
  const workflow = record.workflow_binding || {};
  return workflow.approved_plan_hash === binding.approvedPlanHash
    && workflow.prd_hash === binding.prdHash
    && workflow.project_source_hash === binding.projectSourceHash
    && workflow.project_source_algorithm === "sha256-path-content-v1";
}
function runnerArchiveCovers(calls, type, name, binding, allowedCommands) {
  const attempts = calls.filter(call => call && call.record_source === "capability-runner"
    && allowedCommands.includes(String(call.command || "").toLowerCase()));
  return attempts.some(call => {
    const command = String(call.command || "").toLowerCase();
    if (!isSuccessfulBoundRunnerCall(call, binding, command, type)) return false;
    return intactArchivedEvidence(call, type).some(item => item.destination === `artifacts/${name}`);
  });
}
function readRelationsMilestones() {
  if (!exists("relations.json")) return [];
  try {
    const graph = JSON.parse(read("relations.json").replace(/^\uFEFF/, ""));
    return unique((graph.nodes || [])
      .filter(node => node && node.type === "milestone")
      .map(node => String(node.id || "").toUpperCase())
      .filter(Boolean));
  } catch {
    return [];
  }
}
function meaningfulTraceText(value) {
  const text = String(value || "").trim();
  return text.length >= 3 && !/^(?:none|n\/?a|unknown|ok)$/i.test(text);
}
function meaningfulStageSummary(name) {
  const text = readArtifactText(name);
  if (!text) return false;
  const prose = text.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("#") && !/^Generated At:/i.test(line))
    .join(" ")
    .trim();
  return meaningfulTraceText(prose)
    && !/^(?:no\s+(?:stage\s+task\s+)?summary(?:\s+text)?\s+provided|placeholder|todo|tbd)[.!]?$/i.test(prose);
}
function validSkillCallForSr(call, sr) {
  return call && call.schema_version === "veripilot.skill_call.v1"
    && String(call.milestone || "").toUpperCase() === String(requestedMilestone || call.milestone || "").toUpperCase()
    && String(call.sr || "").toUpperCase() === sr
    && String(call.phase || "").toLowerCase() === "selection_loop"
    && String(call.skill || "").toLowerCase() === "kit-selection"
    && meaningfulTraceText(call.reason)
    && meaningfulTraceText(call.output);
}
function validBuildCallForSr(call, sr) {
  return call && call.schema_version === "veripilot.agent_call.v1"
    && String(call.sr || "").toUpperCase() === sr
    && String(call.phase || "").toLowerCase() === "build_loop"
    && String(call.agent || "").toLowerCase() === "harmony-app-builder"
    && String(call.status || "").toLowerCase() === "ok"
    && meaningfulTraceText(call.subtask)
    && meaningfulTraceText(call.reason)
    && meaningfulTraceText(call.output);
}
// Shared with selection_loop preflight so a kit-map that passes early cannot
// fail here for format reasons.
function kitMapCoversSr(text, sr) {
  return kitMapIntegrity.coversSr(text, sr);
}
function invalidSkillCallMilestones(calls, allowedMilestones) {
  return calls.filter(call => !pilotProtocol.validateTraceMilestone(call.milestone, allowedMilestones).ok);
}
function canonicalSamePath(left, right) {
  try { return fs.realpathSync(left) === fs.realpathSync(right); }
  catch { return false; }
}
function isRunnerBuildAttempt(call) {
  return String(call && call.phase || "").toLowerCase() === "build_loop"
    && String(call && call.command || "").toLowerCase() === "build"
    && call && call.record_source === "capability-runner";
}
function isSuccessfulCapabilityBuild(call, binding) {
  const phase = String(call.phase || "").toLowerCase();
  const command = String(call.command || "").toLowerCase();
  const status = String(call.status || "").toLowerCase();
  const adapterStatus = String(call.adapter_status || "").toLowerCase();
  const exitCode = Number(call.exit_code);
  const validation = call.output_validation || {};
  const declared = new Set(Array.isArray(call.evidence) ? call.evidence : []);
  const archived = Array.isArray(call.archived_evidence) ? call.archived_evidence : [];
  const intactTypes = new Set(archived.filter(item => {
    if (!item || item.ok !== true || String(item.milestone || "").toUpperCase() !== String(call.milestone || "").toUpperCase()) return false;
    if (!/^artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(item.destination || ""))) return false;
    const name = String(item.destination).slice("artifacts/".length);
    if (!name.toLowerCase().startsWith(`${String(call.milestone || "").toLowerCase()}-`)) return false;
    const artifact = safeArtifactSnapshot(name);
    if (!artifact || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || ""))) return false;
    try {
      if (hashBuffer(artifact.buffer) !== item.sha256) return false;
      if (item.type === "build_log") return looksSuccessfulBuildLog(name);
      if (item.type === "hap_artifact") {
        return binaryEvidence.inspectEvidenceBuffer(artifact.buffer, "hap_artifact", artifact.file).ok;
      }
      return true;
    }
    catch { return false; }
  }).map(item => item.type));
  const archivedBuildProof = declared.has("build_log")
    && declared.has("hap_artifact")
    && intactTypes.has("build_log")
    && intactTypes.has("hap_artifact");
  return phase === "build_loop" && command === "build"
    && call.record_source === "capability-runner"
    && validation.ok === true
    && validation.expected_schema === "veripilot.adapter_result.v1"
    && validation.actual_schema === "veripilot.adapter_result.v1"
    && archivedBuildProof
    && canonicalSamePath(call.project, binding.project)
    && call.workflow_binding
    && call.workflow_binding.approved_plan_hash === binding.approvedPlanHash
    && call.workflow_binding.prd_hash === binding.prdHash
    && call.workflow_binding.project_source_hash === binding.projectSourceHash
    && call.workflow_binding.project_source_algorithm === "sha256-path-content-v1"
    && Number.isFinite(exitCode) && exitCode === 0
    && (status === "ok" || status === "available")
    && (adapterStatus === "ok" || adapterStatus === "available");
}
function isRunnerScreenshotAttempt(call) {
  return call && call.record_source === "capability-runner"
    && String(call.command || "").toLowerCase() === "screenshot";
}
function isSuccessfulCapabilityScreenshot(call, binding) {
  if (!call || call.record_source !== "capability-runner" || !canonicalSamePath(call.project, binding.project)) return false;
  const validation = call.output_validation || {};
  const archived = Array.isArray(call.archived_evidence) ? call.archived_evidence : [];
  const intactScreenshot = archived.some(item => {
    if (!item || item.ok !== true || item.type !== "app_screenshot"
        || String(item.milestone || "").toUpperCase() !== String(call.milestone || "").toUpperCase()
        || !/^artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(item.destination || ""))
        || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || ""))) return false;
    const name = String(item.destination).slice("artifacts/".length);
    const milestonePrefix = String(call.milestone || "").toLowerCase();
    if (![`${milestonePrefix}-`, `milestone-${milestonePrefix}-`]
      .some(prefix => name.toLowerCase().startsWith(prefix))) return false;
    const artifact = safeArtifactSnapshot(name);
    if (!artifact || !binaryEvidence.inspectEvidenceBuffer(artifact.buffer, "app_screenshot", artifact.file).ok) return false;
    try { return hashBuffer(artifact.buffer) === item.sha256; }
    catch { return false; }
  });
  return String(call.status || "").toLowerCase() === "ok"
    && String(call.adapter_status || "").toLowerCase() === "ok"
    && Number(call.exit_code) === 0
    && validation.ok === true
    && validation.expected_schema === "veripilot.adapter_result.v1"
    && validation.actual_schema === "veripilot.adapter_result.v1"
    && call.workflow_binding
    && call.workflow_binding.approved_plan_hash === binding.approvedPlanHash
    && call.workflow_binding.prd_hash === binding.prdHash
    && call.workflow_binding.project_source_hash === binding.projectSourceHash
    && call.workflow_binding.project_source_algorithm === "sha256-path-content-v1"
    && intactScreenshot;
}
function intactArchivedEvidence(call, type) {
  return (Array.isArray(call && call.archived_evidence) ? call.archived_evidence : []).filter(item => {
    if (!item || item.ok !== true || item.type !== type
        || String(item.milestone || "").toUpperCase() !== String(call && call.milestone || "").toUpperCase()
        || !/^artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(item.destination || ""))
        || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || ""))) return false;
    const name = String(item.destination).slice("artifacts/".length);
    const milestonePrefix = String(call && call.milestone || "").toLowerCase();
    if (![`${milestonePrefix}-`, `milestone-${milestonePrefix}-`]
      .some(prefix => name.toLowerCase().startsWith(prefix))) return false;
    const artifact = safeArtifactSnapshot(name);
    try { return Boolean(artifact) && hashBuffer(artifact.buffer) === item.sha256; }
    catch { return false; }
  });
}
function isSuccessfulBoundRunnerCall(call, binding, command, evidenceType) {
  if (!call || call.record_source !== "capability-runner" || String(call.command || "").toLowerCase() !== command
      || String(call.status || "").toLowerCase() !== "ok" || String(call.adapter_status || "").toLowerCase() !== "ok"
      || Number(call.exit_code) !== 0 || !canonicalSamePath(call.project, binding.project)) return false;
  const validation = call.output_validation || {};
  const workflow = call.workflow_binding || {};
  if (validation.ok !== true || validation.expected_schema !== "veripilot.adapter_result.v1"
      || validation.actual_schema !== "veripilot.adapter_result.v1"
      || workflow.approved_plan_hash !== binding.approvedPlanHash || workflow.prd_hash !== binding.prdHash
      || workflow.project_source_hash !== binding.projectSourceHash
      || workflow.project_source_algorithm !== "sha256-path-content-v1") return false;
  const evidence = intactArchivedEvidence(call, evidenceType);
  if (!evidence.length) return false;
  return evidenceType !== "test_results" || evidence.some(item => looksSuccessfulTestResult(item.destination.slice("artifacts/".length)));
}
function isSuccessfulUiAssertion(call, binding, prdText, milestone, srs) {
  if (!isSuccessfulBoundRunnerCall(call, binding, "dump-layout", "verify_output")) return false;
  const assertion = call.adapter_summary && call.adapter_summary.ui_assertion;
  const expected = String(assertion && assertion.expected || "").trim();
  if (!assertion || assertion.required !== true || assertion.matched !== true
      || !uiAssertionIntegrity.inspectScopedExpectation(prdText, milestone, srs, expected).ok) return false;
  return intactArchivedEvidence(call, "verify_output").some(item => {
    const name = item.destination.slice("artifacts/".length);
    try { return safeArtifactSnapshot(name).text.toLocaleLowerCase().includes(expected.toLocaleLowerCase()); }
    catch { return false; }
  });
}
function prdStatusPassesSr(text, sr) {
  const srPattern = new RegExp(`\\b${sr}\\b`);
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line.trim().startsWith("|") || !srPattern.test(line)) continue;
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
    const statusText = cells.filter(cell => !srPattern.test(cell)).join(" ");
    if (/\b(?:fail(?:ed)?|pending|blocked|not[_ -]?implemented|todo|tbd)\b|❌|⏸/i.test(statusText)) return false;
    if (/\b(?:pass(?:ed)?|implemented|complete(?:d)?|done|verified|success(?:ful)?|ok)\b|✅|🟢/i.test(statusText)) return true;
  }
  return false;
}

function visualDebtIsResolved(debt) {
  const status = String(debt && debt.status || "").toLowerCase();
  return ["resolved", "cleared", "runtime_screenshot_present"].includes(status);
}
function visualAcceptanceDebts(state) {
  const debts = {};
  const current = state && state.visual_acceptance_debts;
  if (current && typeof current === "object" && !Array.isArray(current)) {
    for (const [id, debt] of Object.entries(current)) {
      if (!debt || typeof debt !== "object" || visualDebtIsResolved(debt)) continue;
      debts[String(id).toUpperCase()] = { ...debt, milestone: String(debt.milestone || id).toUpperCase() };
    }
  }
  // Migrate the pre-map scalar without dropping state written by older builds.
  const legacy = state && state.visual_acceptance_debt;
  if (legacy && typeof legacy === "object" && !Array.isArray(legacy) && !visualDebtIsResolved(legacy)) {
    const id = String(legacy.milestone || state.current_milestone || "UNSCOPED").toUpperCase();
    if (!debts[id]) debts[id] = { ...legacy, milestone: id };
  }
  return debts;
}
function syncVisualAcceptanceDebts(state, debts) {
  const normalized = {};
  for (const [id, debt] of Object.entries(debts || {})) {
    if (!debt || typeof debt !== "object" || visualDebtIsResolved(debt)) continue;
    const milestone = String(debt.milestone || id).toUpperCase();
    normalized[milestone] = { ...debt, milestone };
  }
  state.visual_acceptance_debts = normalized;
  // Retain a scalar alias for readers that predate per-milestone debt. It is
  // informational only; visual_acceptance_debts is the canonical collection.
  const first = Object.keys(normalized).sort()[0];
  state.visual_acceptance_debt = first ? normalized[first] : null;
  return normalized;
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
  const runtimeCommands = new Set(["emulator-start", "run", "install", "screenshot", "dump-layout", "click", "click-by-layout", "unlock", "aa-start", "aa-stop"]);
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
function relationRequiresEdges() {
  if (!exists("relations.json")) return [];
  try {
    const graph = JSON.parse(read("relations.json").replace(/^\uFEFF/, ""));
    return (graph.edges || []).filter(edge => edge && edge.type === "requires");
  } catch {
    return [];
  }
}
function requiredMilestoneViolations(milestones, milestone, state) {
  const id = String(milestone || "").toUpperCase();
  const graphDependencies = relationRequiresEdges()
    .filter(edge => String(edge.from || "").toUpperCase() === id)
    .map(edge => String(edge.to || "").toUpperCase());
  const stateDependencies = state && state.milestones && state.milestones[id]
    ? state.milestones[id].depends_on || []
    : [];
  const dependencies = unique([...graphDependencies, ...stateDependencies.map(value => String(value).toUpperCase())])
    .filter(dep => milestones[dep]);
  const stateMilestones = state && state.milestones || {};
  return dependencies
    .map(id => ({ id, status: stateMilestones[id] && stateMilestones[id].status || "pending" }))
    .filter(item => item.status !== "accepted");
}
function hardDependentMilestoneIds(milestones, milestone) {
  const id = String(milestone || "").toUpperCase();
  return unique(relationRequiresEdges()
    .filter(edge => String(edge.to || "").toUpperCase() === id)
    .map(edge => String(edge.from || "").toUpperCase()))
    .filter(dependent => milestones[dependent]);
}
function acceptedAt(state, milestone) {
  const ms = state && state.milestones && state.milestones[milestone] || {};
  const acceptance = ms.acceptance || {};
  if (ms.status !== "accepted" || !["accepted", "visual_deferred"].includes(acceptance.last_decision)) return null;
  const at = Date.parse(acceptance.last_attempt_at || "");
  return Number.isNaN(at) ? null : at;
}
function traceIsTooEarly(call, currentAcceptedAt) {
  if (!currentAcceptedAt) return true;
  const generatedAt = Date.parse(call.generated_at || "");
  return Number.isNaN(generatedAt) || generatedAt <= currentAcceptedAt;
}
function futureBuildTraceViolations(milestones, milestone, state) {
  const future = new Set(hardDependentMilestoneIds(milestones, milestone));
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
  const future = new Set(hardDependentMilestoneIds(milestones, milestone));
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

  for (const name of ["IR.md", "SR.md", "kit-map.md", "PilotPlan.md", "relations.json", "PRD.md"]) {
    if (exists(name)) read(name);
  }

  const plan = exists("PilotPlan.md") ? read("PilotPlan.md") : "";
  const milestones = plan ? parseMilestones(plan) : {};
  const initialStateSnapshot = readStateSnapshot();
  const state = initialStateSnapshot.exists ? initialStateSnapshot.value : {};
  const milestone = requestedMilestone || (state && state.current_milestone) || Object.keys(milestones)[0] || "M1";
  let relationCheck;
  try {
    const graph = JSON.parse(read("relations.json").replace(/^\uFEFF/, ""));
    relationCheck = pilotRelations.validateGraph(graph, reqDir, {
      planText: plan,
      srText: read("SR.md"),
      relationsPresent: true
    });
  } catch (error) {
    relationCheck = { ok: false, errors: [error.message], graph: { nodes: [], edges: [] } };
  }
  const relationInfo = relationCheck.ok ? pilotRelations.milestoneInfoFromGraph(relationCheck.graph) : {};
  const parsedMilestoneInfo = milestones[milestone] || { title: "", srs: [] };
  const milestoneInfo = {
    ...parsedMilestoneInfo,
    srs: relationInfo[milestone] ? relationInfo[milestone].contains_srs : parsedMilestoneInfo.srs
  };
  const currentPlanHash = plan ? hashText(plan) : null;
  const approvedPlanHash = state.approved_plan_hash || null;
  if (write) {
    process.once("SIGINT", () => {
      try {
        const interruptedSnapshot = readStateSnapshot();
        const interrupted = interruptedSnapshot.exists ? interruptedSnapshot.value : {};
        pilotAuto.stopRun(reqDir, interrupted, {
          reason: "user_interrupt",
          milestone,
          loop: "qa_loop"
        });
        pilotAuto.writeState(reqDir, interrupted, interruptedSnapshot);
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
    pilotAuto.writeState(reqDir, state, initialStateSnapshot);
    refreshReadme(milestone);
    console.log("pilot-qa: awaiting_human");
    process.exit(0);
  }
  const autoMode = Boolean(attempt.autoActive);
  add("relations graph is valid and current", relationCheck.ok,
    relationCheck.ok ? "" : relationCheck.errors.join("; "));
  const planApproval = approvalIntegrity.inspectPlanApproval(reqDir, state, currentPlanHash);
  add("PilotPlan revision is explicitly approved", planApproval.ok,
    planApproval.ok ? "" : planApproval.reason);
  add(`milestone ${milestone} exists in PilotPlan`, Boolean(milestones[milestone]));
  add(`milestone ${milestone} has SR ids`, milestoneInfo.srs.length > 0,
    "expected SR ids under milestone heading");
  const preBuildIntegrity = workflowIntegrity.inspectPreBuild(reqDir);
  for (const gate of preBuildIntegrity.checks) {
    add(gate.name, gate.ok, gate.reason);
  }
  const previousViolations = requiredMilestoneViolations(milestones, milestone, state);
  add("required milestones accepted", previousViolations.length === 0,
    previousViolations.length
      ? previousViolations.map(item => `${item.id}: ${item.status}`).join(", ")
      : "");
  const acceptedAndCurrent = Object.keys(milestones).filter(id => id === milestone
    || String(state.milestones && state.milestones[id] && state.milestones[id].status || "").toLowerCase() === "accepted");
  const regressionGates = project
    ? workflowIntegrity.inspectMilestones(reqDir, project, acceptedAndCurrent)
    : { checks: [] };
  for (const gate of regressionGates.checks) add(gate.name, gate.ok, gate.reason);

  const prdStatus = exists("prd-status.md") ? read("prd-status.md") : "";
  const statusSrs = unique(acceptedAndCurrent.flatMap(id => milestones[id] ? milestones[id].srs : []));
  const missingStatus = statusSrs.filter(id => !statusIntegrity.prdStatusTablePassesSr(prdStatus, id));
  add("prd-status covers milestone SR ids", missingStatus.length === 0,
    missingStatus.length ? `missing ${missingStatus.join(", ")}` : "");

  const artifacts = artifactList();
  const evidence = artifactEvidenceScoped(artifacts, milestone);
  const currentPrdHash = exists("PRD.md") ? hashText(read("PRD.md")) : null;
  let currentProjectSourceHash = null;
  try {
    currentProjectSourceHash = project
      ? projectRevision.projectSourceRevision(project, { requestDir: reqDir }).hash
      : null;
  } catch {}
  const screenshotHashes = evidence.appScreenshot.map(name => {
    const artifact = safeArtifactSnapshot(name);
    return `${name}=${hashBuffer(artifact.buffer)}`;
  }).sort();
  const evidenceBinding = {
    approvedPlanHash,
    prdHash: currentPrdHash,
    project,
    projectSourceHash: currentProjectSourceHash,
    screenshotHashes
  };
  const capabilityCalls = readCapabilityCalls(milestone);
  const latestBuildIntegrity = buildIntegrity.inspectLatestBuild(reqDir, milestone, evidenceBinding);
  evidenceBinding.latestBuildRunId = latestBuildIntegrity.ok ? latestBuildIntegrity.runId : null;
  evidenceBinding.latestBuildEvidenceHashes = latestBuildIntegrity.ok ? latestBuildIntegrity.evidenceHashes : [];
  const provenanceRecords = readEvidenceProvenance(milestone);
  const manualVerifyEvidence = evidence.verifyOutput.some(name =>
    provenanceRecords.some(record => provenanceCovers(record, "verify_output", name, evidenceBinding)));
  const runnerVerifyEvidence = evidence.verifyOutput.some(name =>
    runnerArchiveCovers(capabilityCalls, "verify_output", name, evidenceBinding,
      ["build", "run", "install", "aa-start", "aa-stop", "dump-layout", "click-by-layout", "screenshot"]));
  const currentVerifyEvidence = autoMode ? runnerVerifyEvidence : manualVerifyEvidence || runnerVerifyEvidence;
  const manualInstallEvidence = evidence.installOutput.some(name =>
    provenanceRecords.some(record => provenanceCovers(record, "verify_output", name, evidenceBinding)));
  const runnerInstallEvidence = evidence.installOutput.some(name =>
    runnerArchiveCovers(capabilityCalls, "verify_output", name, evidenceBinding, ["run", "install"]));
  const currentInstallEvidence = autoMode ? runnerInstallEvidence : manualInstallEvidence || runnerInstallEvidence;
  const meaningfulStageSummaries = evidence.stageSummary.filter(meaningfulStageSummary);
  const currentSummaryEvidence = meaningfulStageSummaries.some(name =>
    provenanceRecords.some(record => provenanceCovers(record, "stage_task_summary", name, evidenceBinding))
      || runnerArchiveCovers(capabilityCalls, "stage_task_summary", name, evidenceBinding, ["build"]));
  const manualTestEvidence = evidence.testResult.some(name =>
    provenanceRecords.some(record => provenanceCovers(record, "test_results", name, evidenceBinding)));
  const runnerTestEvidence = evidence.testResult.some(name =>
    runnerArchiveCovers(capabilityCalls, "test_results", name, evidenceBinding, ["build", "run"]));
  const currentTestEvidence = autoMode ? runnerTestEvidence : manualTestEvidence || runnerTestEvidence;
  const currentHumanConfirmations = evidence.humanConfirmation.filter(name => humanEvidenceIsCurrent(name, evidenceBinding));
  const currentVisualDeferrals = evidence.visualDeferral.filter(name => humanEvidenceIsCurrent(name, evidenceBinding, { deferral: true }));
  const visualDeferred = currentVisualDeferrals.length > 0 && evidence.appScreenshot.length === 0;
  const allSkillCalls = readSkillCalls(null);
  const skillCalls = readSkillCalls(milestone);
  const agentCalls = readAgentCalls(milestone);
  const relationMilestoneIds = readRelationsMilestones();
  const allowedMilestones = unique([...Object.keys(milestones), ...relationMilestoneIds]);
  const traceGate = traceIntegrity.inspect(reqDir, allowedMilestones);
  add("authoritative trace logs are valid", traceGate.ok, traceGate.ok ? "" : traceGate.errors.join("; "));
  const badSkillMilestones = invalidSkillCallMilestones(allSkillCalls, allowedMilestones);
  const buildAgentCalls = agentCalls.filter(call => milestoneInfo.srs.some(sr => validBuildCallForSr(call, sr)));
  const missingBuildAgentSrs = milestoneInfo.srs.filter(sr => !agentCalls.some(call => validBuildCallForSr(call, sr)));
  const missingSkillSrs = milestoneInfo.srs.filter(sr => !skillCalls.some(call => validSkillCallForSr(call, sr)));
  const kitMap = exists("kit-map.md") ? read("kit-map.md") : "";
  const missingKitMapSrs = milestoneInfo.srs.filter(sr => !kitMapCoversSr(kitMap, sr));
  const buildAttempts = capabilityCalls.filter(isRunnerBuildAttempt);
  const latestBuildAttempt = buildAttempts.length ? buildAttempts[buildAttempts.length - 1] : null;
  const successfulBuildCapabilities = latestBuildIntegrity.ok ? [latestBuildIntegrity.call] : [];
  const screenshotAttempts = capabilityCalls.filter(isRunnerScreenshotAttempt);
  const latestScreenshotAttempt = screenshotAttempts.length ? screenshotAttempts[screenshotAttempts.length - 1] : null;
  const latestBuildIndex = latestBuildAttempt ? capabilityCalls.lastIndexOf(latestBuildAttempt) : -1;
  const runtimeAttempts = capabilityCalls.filter(call => call && call.record_source === "capability-runner"
    && String(call.command || "").toLowerCase() === "run");
  const latestRuntimeAttempt = runtimeAttempts.length ? runtimeAttempts[runtimeAttempts.length - 1] : null;
  const latestRuntimeIndex = latestRuntimeAttempt ? capabilityCalls.lastIndexOf(latestRuntimeAttempt) : -1;
  const installAttempts = capabilityCalls.filter(call => call && call.record_source === "capability-runner"
    && String(call.command || "").toLowerCase() === "install");
  const latestInstallAttempt = installAttempts.length ? installAttempts[installAttempts.length - 1] : null;
  const latestInstallIndex = latestInstallAttempt ? capabilityCalls.lastIndexOf(latestInstallAttempt) : -1;
  const launchAttempts = capabilityCalls.filter(call => call && call.record_source === "capability-runner"
    && String(call.command || "").toLowerCase() === "aa-start");
  const latestLaunchAttempt = launchAttempts.length ? launchAttempts[launchAttempts.length - 1] : null;
  const latestLaunchIndex = latestLaunchAttempt ? capabilityCalls.lastIndexOf(latestLaunchAttempt) : -1;
  const assertionAttempts = capabilityCalls.filter(call => call && call.record_source === "capability-runner"
    && String(call.command || "").toLowerCase() === "dump-layout");
  const latestAssertionAttempt = assertionAttempts.length ? assertionAttempts[assertionAttempts.length - 1] : null;
  const latestAssertionIndex = latestAssertionAttempt ? capabilityCalls.lastIndexOf(latestAssertionAttempt) : -1;
  const latestScreenshotIndex = latestScreenshotAttempt ? capabilityCalls.lastIndexOf(latestScreenshotAttempt) : -1;
  const runnerBinding = {
    project,
    approvedPlanHash,
    prdHash: currentPrdHash,
    projectSourceHash: currentProjectSourceHash
  };
  const builtHapHashes = new Set(latestBuildIntegrity.ok
    ? (latestBuildIntegrity.call.archived_evidence || [])
      .filter(item => item && item.ok === true && item.type === "hap_artifact"
        && /^[a-f0-9]{64}$/i.test(String(item.sha256 || "")))
      .map(item => String(item.sha256).toLowerCase())
    : []);
  const installedHapHash = latestInstallAttempt && latestInstallAttempt.adapter_summary
    && latestInstallAttempt.adapter_summary.installed_hap
    ? String(latestInstallAttempt.adapter_summary.installed_hap.sha256 || "").toLowerCase()
    : "";
  const runnerInstallCurrent = latestBuildIntegrity.ok && latestInstallIndex > latestBuildIndex
    && isSuccessfulBoundRunnerCall(latestInstallAttempt, runnerBinding, "install", "verify_output")
    && Boolean(installedHapHash) && builtHapHashes.has(installedHapHash);
  const runnerLaunchCurrent = runnerInstallCurrent && latestLaunchIndex > latestInstallIndex
    && isSuccessfulBoundRunnerCall(latestLaunchAttempt, runnerBinding, "aa-start", "verify_output");
  const runnerRunCurrent = latestBuildIntegrity.ok && latestRuntimeIndex > latestBuildIndex
    && isSuccessfulBoundRunnerCall(latestRuntimeAttempt, runnerBinding, "run", "test_results");
  const runnerRuntimeCurrent = runnerRunCurrent || runnerLaunchCurrent;
  const runtimeChainIndex = Math.max(
    runnerRunCurrent ? latestRuntimeIndex : -1,
    runnerLaunchCurrent ? latestLaunchIndex : -1
  );
  const runnerAssertionCurrent = runnerRuntimeCurrent && latestAssertionIndex > runtimeChainIndex
    && isSuccessfulUiAssertion(
      latestAssertionAttempt,
      runnerBinding,
      exists("PRD.md") ? read("PRD.md") : "",
      milestone,
      milestoneInfo.srs
    );
  const runnerScreenshotCurrent = runnerAssertionCurrent && latestScreenshotIndex > latestAssertionIndex
    && isSuccessfulCapabilityScreenshot(latestScreenshotAttempt, runnerBinding);
  const runnerScreenshotNames = runnerScreenshotCurrent
    ? intactArchivedEvidence(latestScreenshotAttempt, "app_screenshot")
      .map(item => item.destination.slice("artifacts/".length)).sort()
    : [];
  const runtimeOpportunity = runtimeCaptureOpportunity(capabilityCalls);
  const runtimeAttemptCalls = runtimeEvidenceAttemptCalls(capabilityCalls);
  const visualDeferralRuntimeCovered = !visualDeferred
    || !runtimeOpportunity.required
    || currentHumanConfirmations.length > 0
    || runtimeAttemptCalls.length > 0;
  add("artifacts include HAP artifact", evidence.hapArtifact.length > 0,
    evidence.invalidHapArtifact.length
      ? `invalid non-ZIP HAP file(s): ${evidence.invalidHapArtifact.join(", ")}`
      : "expected artifacts/*.hap");
  add("artifacts include build log", evidence.buildLog.length > 0,
    evidence.invalidBuildLog && evidence.invalidBuildLog.length
      ? `failed/invalid build log(s): ${evidence.invalidBuildLog.join(", ")}`
      : "expected successful build/hvigor/go log under artifacts/");
  add("artifacts include verify output", evidence.verifyOutput.length > 0,
    evidence.invalidVerifyOutput && evidence.invalidVerifyOutput.length
      ? `failed/invalid verify output(s): ${evidence.invalidVerifyOutput.join(", ")}`
      : "expected successful verify-app/signature output under artifacts/");
  add("artifacts include install acceptance output", evidence.installOutput.length > 0,
    "expected a successful install/device-acceptance or devecocli run output under artifacts/");
  add("artifacts include stage task summary", meaningfulStageSummaries.length > 0,
    evidence.stageSummary.length
      ? "stage task summary is empty or placeholder-only"
      : "expected milestone/stage task summary under artifacts/");
  add("artifacts include app screenshot", evidence.appScreenshot.length > 0,
    evidence.invalidAppScreenshot.length
      ? `invalid image signature(s): ${evidence.invalidAppScreenshot.join(", ")}`
      : "expected real device/emulator app screenshot under artifacts/");
  add("runtime screenshot provenance is current",
    evidence.appScreenshot.length === 0 || currentHumanConfirmations.length > 0 || runnerScreenshotCurrent,
    evidence.appScreenshot.length
      ? "require a current capability-runner screenshot archive or explicit workflow-bound human confirmation"
      : "");

  // A declared journey contract is a promise about what the device must show.
  // When one exists for this milestone it must have a current, fully passing run
  // bound to the installed build: the strongest evidence class stops being prose
  // a driver executed by hand.
  const journeyContract = journeyRunner.loadJourney(reqDir, milestone);
  if (journeyContract) {
    const journeyBindings = {
      installed_hap_sha256: installedHapHash || undefined,
      plan_hash: approvedPlanHash,
      prd_hash: currentPrdHash,
      project_source_hash: currentProjectSourceHash
    };
    const journeyVerdict = journeyRunner.verifiedAcs(reqDir, milestone, journeyBindings);
    const declaredAcs = [...new Set(journeyContract.steps.flatMap(step => step.ac_refs || []))];
    const uncovered = declaredAcs.filter(ac => !journeyVerdict.acs.includes(ac));
    add("declared device journey passed on the current build", journeyVerdict.ok,
      journeyVerdict.ok ? "" : journeyVerdict.reason);
    add("device journey covers every acceptance criterion it declares",
      !journeyVerdict.ok || uncovered.length === 0,
      uncovered.length ? `no passing step exercised ${uncovered.join(", ")}` : "");
  }
  add("artifacts include test results", evidence.testResult.length > 0,
    "expected test/QA result output under artifacts/");
  add("non-build QA evidence provenance is current",
    currentVerifyEvidence && currentInstallEvidence && currentSummaryEvidence && currentTestEvidence,
    [
      currentVerifyEvidence ? "" : "verify_output",
      currentInstallEvidence ? "" : "install_acceptance",
      currentSummaryEvidence ? "" : "stage_task_summary",
      currentTestEvidence ? "" : "test_results"
    ].filter(Boolean).length
      ? `missing current source-bound provenance for ${[
          currentVerifyEvidence ? "" : "verify_output",
          currentInstallEvidence ? "" : "install_acceptance",
          currentSummaryEvidence ? "" : "stage_task_summary",
          currentTestEvidence ? "" : "test_results"
        ].filter(Boolean).join(", ")}`
      : "");
  add("human confirmation is explicit and bound to current workflow", autoMode || visualDeferred || currentHumanConfirmations.length > 0,
    autoMode ? "not required in --auto mode" : visualDeferred ? "covered by current user-confirmed visual_deferral artifact" : "expected Action: approve, Confirmed By: user, and current plan/PRD hashes");
  add("visual deferral is explicit and bound to current workflow",
    evidence.appScreenshot.length > 0 || evidence.visualDeferral.length === 0 || currentVisualDeferrals.length > 0,
    evidence.appScreenshot.length === 0 && evidence.visualDeferral.length && currentVisualDeferrals.length === 0
      ? "visual deferral must record user approval and current plan/PRD hashes"
      : "");
  add("skill-call milestones align with relations", badSkillMilestones.length === 0,
    badSkillMilestones.length ? `invalid: ${badSkillMilestones.map(formatSkillCall).join(", ")}; use GATE-IR for IR gate and Mx only for relations milestones` : "");
  add("kit-map dispatch covers milestone SR ids", missingKitMapSrs.length === 0,
    missingKitMapSrs.length ? `missing valid kit-map dispatch for ${missingKitMapSrs.join(", ")}` : "");
  add("artifacts include skill invocation trace", missingSkillSrs.length === 0,
    missingSkillSrs.length ? `missing valid selection_loop kit-selection trace for ${missingSkillSrs.join(", ")}` : "");
  add("artifacts include build_loop implementation trace", buildAgentCalls.length > 0 && missingBuildAgentSrs.length === 0,
    missingBuildAgentSrs.length
      ? `missing build_loop agent trace for ${missingBuildAgentSrs.join(", ")}`
      : "expected artifacts/agent-calls.jsonl build_loop records for the current milestone");
  add("artifacts include external build capability trace", successfulBuildCapabilities.length > 0,
    capabilityCalls.length
      ? `no validated capability-runner build call found: ${capabilityCalls.map(formatCapabilityCall).join(", ")}`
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
  const hasExternalBlocker = statusIntegrity.hasManualBlocker(blockerText);
  const hardFailures = checks.filter(c => !c.ok);
  const effectiveFailures = visualDeferred
    ? hardFailures.filter(c => c.name !== "artifacts include app screenshot")
    : hardFailures;
  const manualBlockerFailures = new Set(["prd-status covers milestone SR ids"]);
  const unrelatedFailures = effectiveFailures.filter(c => !manualBlockerFailures.has(c.name));
  let decision = "accepted";
  if (unrelatedFailures.length) decision = "rejected";
  else if (hasExternalBlocker) decision = "awaiting_human";
  else if (effectiveFailures.length) decision = "rejected";
  else if (visualDeferred) decision = "visual_deferred";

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
  lines.push(`- install_acceptance: ${evidence.installOutput.length ? evidence.installOutput.map(a => `artifacts/${a}`).join(", ") : "missing"}`);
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

  // A gate decision is recorded whether or not this run writes state, so it can
  // never evaporate into a printed report: the Runtime consumes it separately
  // through gate-consume.js, exactly once, and only while it stays bound.
  const gateRunId = `qa-${milestone.toLowerCase()}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    gateConsume.recordGateResult(reqDir, {
      gate_run_id: gateRunId,
      milestone,
      decision,
      generated_at: new Date().toISOString(),
      project: fs.existsSync(project) ? fs.realpathSync(project) : project,
      write_mode: write ? "state_written" : "report_only",
      failed_checks: effectiveFailures.map(item => item.name),
      bindings: {
        approved_plan_hash: approvedPlanHash,
        prd_hash: currentPrdHash,
        project_source_hash: currentProjectSourceHash,
        evidence_revision: qaBinding.milestoneEvidenceRevision(reqDir, milestone, milestoneInfo.srs).hash
      }
    });
  } catch (error) {
    console.error(`pilot-qa: could not record gate result: ${error.message}`);
  }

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
    const visualDebts = visualAcceptanceDebts(nextState);
    if (visualDeferred) {
      visualDebts[milestone] = {
        milestone,
        status: "deferred_to_final_manual_acceptance",
        evidence: evidence.visualDeferral.map(a => `artifacts/${a}`),
        required_final_action: "Capture a real DevEco Studio/device runtime screenshot for this milestone and archive it with pilot-evidence.js screenshot before final completion."
      };
    } else if (evidence.appScreenshot.length) {
      // Only evidence scoped to this milestone can retire this milestone's debt.
      delete visualDebts[milestone];
    }
    const outstandingVisualDebts = syncVisualAcceptanceDebts(nextState, visualDebts);
    const hasOutstandingVisualDebt = Object.keys(outstandingVisualDebts).length > 0;
    nextState.milestones[milestone] = nextState.milestones[milestone] || { srs: milestoneInfo.srs };
    nextState.milestones[milestone].srs = milestoneInfo.srs;
    nextState.milestones[milestone].status = (decision === "accepted" || decision === "visual_deferred") ? "accepted" : decision === "awaiting_human" ? "awaiting_human" : "qa_failed";
    nextState.milestones[milestone].visual_acceptance = evidence.appScreenshot.length
      ? "runtime_screenshot_present"
      : visualDeferred
        ? "deferred_to_final_manual_acceptance"
        : outstandingVisualDebts[milestone]
          ? outstandingVisualDebts[milestone].status
          : "none";
    if (decision === "accepted" || decision === "visual_deferred") {
      const evidenceRevision = qaBinding.milestoneEvidenceRevisionFromSnapshots(
        milestone,
        milestoneInfo.srs,
        artifactSnapshots,
        prdStatus
      );
      const currentEvidenceRevision = qaBinding.milestoneEvidenceRevision(reqDir, milestone, milestoneInfo.srs);
      if (currentEvidenceRevision.algorithm !== evidenceRevision.algorithm
          || currentEvidenceRevision.hash !== evidenceRevision.hash
          || currentEvidenceRevision.entry_count !== evidenceRevision.entry_count) {
        throw new Error("QA evidence changed between validation and acceptance binding");
      }
      const contractRevision = qaBinding.workflowContractRevisionFromSnapshots(requestSnapshots);
      const currentContractRevision = qaBinding.workflowContractRevision(reqDir);
      if (currentContractRevision.algorithm !== contractRevision.algorithm
          || currentContractRevision.hash !== contractRevision.hash
          || currentContractRevision.file_count !== contractRevision.file_count
          || JSON.stringify(currentContractRevision.components) !== JSON.stringify(contractRevision.components)) {
        throw new Error("workflow contract changed between validation and acceptance binding");
      }
      const finalProjectRevision = projectRevision.projectSourceRevision(project, { requestDir: reqDir });
      if (finalProjectRevision.hash !== currentProjectSourceHash) {
        throw new Error("project source changed between validation and acceptance binding");
      }
      nextState.milestones[milestone].qa_acceptance_binding = {
        schema_version: "veripilot.qa_acceptance_binding.v1",
        accepted_at: new Date().toISOString(),
        decision,
        approved_plan_hash: approvedPlanHash,
        prd_hash: currentPrdHash,
        project: fs.realpathSync(project),
        project_source_hash: currentProjectSourceHash,
        project_source_algorithm: "sha256-path-content-v1",
        evidence_hash: evidenceRevision.hash,
        evidence_algorithm: evidenceRevision.algorithm,
        evidence_entry_count: evidenceRevision.entry_count,
        workflow_contract_hash: contractRevision.hash,
        workflow_contract_algorithm: contractRevision.algorithm,
        workflow_contract_file_count: contractRevision.file_count,
        workflow_contract_components: contractRevision.components,
        latest_build_run_id: latestBuildIntegrity.runId,
        latest_build_evidence_hashes: latestBuildIntegrity.evidenceHashes,
        visual_evidence: (currentHumanConfirmations.length ? evidence.appScreenshot : runnerScreenshotNames).map(name => ({
          destination: `artifacts/${name}`,
          sha256: hashBuffer(safeArtifactSnapshot(name).buffer)
        })),
        visual_provenance: currentHumanConfirmations.length
          ? {
              mode: "human",
              destination: `artifacts/${currentHumanConfirmations[0]}`,
              sha256: hashBuffer(safeArtifactSnapshot(currentHumanConfirmations[0]).buffer)
            }
          : runnerScreenshotCurrent
            ? {
                mode: "runner",
                run_id: latestScreenshotAttempt.run_id,
                build_run_id: latestBuildIntegrity.runId,
                runtime_run_id: latestRuntimeAttempt.run_id,
                assertion_run_id: latestAssertionAttempt.run_id
              }
            : null
      };
    } else {
      delete nextState.milestones[milestone].qa_acceptance_binding;
    }
    nextState.stage = decision === "accepted" ? "qa_accepted" : decision;
    nextState.current_loop = "qa_loop";
    nextState.gate_status = (decision === "accepted" || decision === "visual_deferred") && hasOutstandingVisualDebt
      ? "ready_to_advance_with_visual_debt"
      : decision === "accepted"
        ? "ready_to_advance"
        : "awaiting_user";
    nextState.last_user_action = null;
    nextState.next_options = ["approve", "feedback", "back", "pause"];
    nextState.last_transition = {
      from: "build_loop",
      to: "qa_loop",
      reason: "milestone build artifacts are ready for QA",
      action: "run pilot-qa",
      user_visible: true,
      // Running deterministic QA is not itself an explicit user approval.
      approved_by_user: false
    };
    nextState.current_milestone = milestone;
    nextState.last_blocker = (decision === "accepted" || decision === "visual_deferred") ? null : {
      type: decision,
      message: effectiveFailures.map(c => c.name).join("; ") || "External/manual verification required."
    };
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
    writeJsonAtomic(file("pilot-state.json"), nextState, initialStateSnapshot, "authoritative pilot state");
    refreshReadme(milestone);
  }

  console.log(`pilot-qa: ${decision}`);
  process.exit(decision === "rejected" ? 1 : 0);
} catch (e) {
  console.error("pilot-qa.js error:", e.message);
  process.exit(1);
}
