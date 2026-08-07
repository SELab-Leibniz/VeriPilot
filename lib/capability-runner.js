#!/usr/bin/env node
// capability-runner.js - execute a declared external adapter command.
// Exit code mirrors the adapter command unless validation or evidence archival fails.
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const registry = require("./capability-registry.js");
const projectLock = require("./lock.js");
const projectRevision = require("./project-revision.js");
const workspaceConfig = require("./workspace-config.js");
const safeArtifacts = require("./safe-artifacts.js");

const HELP = `capability-runner.js - run a VeriPilot external capability command
  node lib/capability-runner.js <capability-id|manifest> <command> [--root <dir>] [--project <dir>] [--req-dir <dir>] [--artifacts <dir>] [--milestone M1] [--archive-evidence] [--lock-token <token>] [--var k=v] [--dry-run] [--json]

Commands are declared in veripilot.capability.json. The runner expands
templates such as \${project}, \${req_dir}, \${artifacts}, \${veripilot_root},
\${capability_dir}, and \${custom_var}; then it runs argv without a shell.

If --project is omitted, \${project} resolves through workspace-config.js,
defaulting to the current Claude project directory. App names and req ids are
not project paths; pass VERIPILOT_APP_NAME for create metadata instead.

Adapters can print veripilot.adapter_result.v1 or veripilot.adapter_doctor.v1
JSON to stdout. With --archive-evidence, artifact paths in adapter_result are
copied into <req-dir>/artifacts through lib/pilot-evidence.js.`;

function hasFlag(rest, name) {
  return rest.includes(name);
}
function arg(rest, name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] ? rest[i + 1] : fallback;
}
function parseVars(rest) {
  const vars = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] !== "--var") continue;
    const raw = rest[i + 1] || "";
    const eq = raw.indexOf("=");
    if (eq <= 0) throw new Error("--var must use key=value");
    vars[raw.slice(0, eq)] = raw.slice(eq + 1);
    i += 1;
  }
  return vars;
}
function resolveUserPath(raw, base) {
  if (!raw) return "";
  return path.resolve(path.isAbsolute(raw) ? raw : path.join(base, raw));
}
function resolveProjectPath(rawProject, projectBase) {
  if (rawProject) return resolveUserPath(rawProject, projectBase);
  return workspaceConfig.resolveProjectRoot({ claudeProjectRoot: projectBase, cwd: process.cwd() });
}
function normalizeExecutable(argv) {
  if (!argv.length) return argv;
  if (argv[0] === "node") return [process.execPath, ...argv.slice(1)];
  return argv;
}
function normalizeMilestone(value) {
  return String(value || "M1").toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}
function isInside(parent, child) {
  if (!parent || !child) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function assertMutationLock(run, options) {
  const mutatesProject = ["create", "build", "clean", "run"].includes(run.command)
    || (run.side_effects || []).some(effect => ["write_project", "write_project_build_cache"].includes(effect));
  if (!mutatesProject) return;
  if (!options.project || !options.reqDir) {
    throw new Error(`${run.command} mutates the target project and requires --project plus --req-dir for lock ownership`);
  }
  const expectedReqId = path.basename(fs.realpathSync(options.reqDir));
  const lockRoot = run.command === "create" ? path.dirname(path.resolve(options.project)) : options.project;
  const inspected = projectLock.inspectLock(lockRoot);
  if (inspected.status !== "held" || !inspected.lock || inspected.lock.req_id !== expectedReqId) {
    const owner = inspected.lock && inspected.lock.req_id ? `; held by ${inspected.lock.req_id}` : "";
    throw new Error(`${run.command} requires a live v2 project lock for request ${expectedReqId} (status=${inspected.status}${owner})`);
  }
  if (!options.lockToken || options.lockToken !== inspected.lock.owner_token) {
    throw new Error(`${run.command} requires the owner token for the current project lock; pass --lock-token from lock.js acquire`);
  }
  return { lockRoot, ownerToken: inspected.lock.owner_token, reqId: expectedReqId };
}
function validateAdapterOutput(value, expectedSchema, expectedEvidence = []) {
  const errors = [];
  if (!expectedSchema) return { ok: true, expected_schema: null, actual_schema: value && value.schema_version || null, errors };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, expected_schema: expectedSchema, actual_schema: null, errors: ["adapter did not emit a JSON object"] };
  }
  if (value.schema_version !== expectedSchema) errors.push(`schema_version must be ${expectedSchema}`);
  const status = String(value.status || "").toLowerCase();
  const allowedStatuses = expectedSchema === "veripilot.adapter_doctor.v1"
    ? new Set(["available", "missing", "blocked", "partial"])
    : new Set(["ok", "failed", "blocked", "partial"]);
  if (!allowedStatuses.has(status)) errors.push(`invalid adapter status: ${value.status || "missing"}`);
  if (expectedSchema === "veripilot.adapter_doctor.v1") {
    if (value.tools !== undefined && !Array.isArray(value.tools)) errors.push("doctor output tools must be an array");
    if (value.capabilities !== undefined && !Array.isArray(value.capabilities)) errors.push("doctor output capabilities must be an array");
  } else {
    if (!Array.isArray(value.artifacts)) errors.push("adapter result artifacts must be an array");
    for (const [index, artifact] of (Array.isArray(value.artifacts) ? value.artifacts : []).entries()) {
      if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
        errors.push(`artifacts[${index}] must be an object`);
        continue;
      }
      if (!evidenceCommandFor(artifact.type)) errors.push(`artifacts[${index}] has unsupported type: ${artifact.type || "missing"}`);
      if (!String(artifact.path || artifact.source || "").trim()) errors.push(`artifacts[${index}] path is required`);
    }
    if (status === "ok") {
      const actualTypes = new Set((value.artifacts || []).map(item => item && item.type).filter(Boolean));
      for (const type of expectedEvidence || []) {
        if (!actualTypes.has(type)) errors.push(`successful adapter result is missing declared evidence type: ${type}`);
      }
    }
  }
  return {
    ok: errors.length === 0,
    expected_schema: expectedSchema,
    actual_schema: value.schema_version || null,
    errors
  };
}
function tryParseJson(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch {}
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{") && !lines[i].startsWith("[")) continue;
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
}
function evidenceCommandFor(type) {
  const map = {
    hap_artifact: { cmd: "copy", flags: ["--type", "hap_artifact"] },
    build_log: { cmd: "copy", flags: ["--type", "build_log"] },
    verify_output: { cmd: "copy", flags: ["--type", "verify_output"] },
    app_screenshot: { cmd: "screenshot", flags: [] },
    test_results: { cmd: "test-result", flags: [] }
  };
  return map[type] || null;
}
function resolveCommand(record, commandName, options = {}) {
  const checked = registry.validateManifest(record.manifest);
  if (!checked.ok) {
    throw new Error(`invalid capability manifest: ${checked.errors.join("; ")}`);
  }
  const command = record.manifest.commands[commandName];
  if (!command) throw new Error(`capability ${record.manifest.id} has no command: ${commandName}`);
  const resolvedCtx = {
    veripilot_root: path.resolve(options.root || path.resolve(__dirname, "..")),
    capability_dir: record.capability_dir,
    manifest_path: record.manifest_path,
    project: options.project || "",
    req_dir: options.reqDir || "",
    artifacts: options.artifacts || "",
    cwd: process.cwd(),
    vars: options.vars || {}
  };
  const argv = normalizeExecutable(command.argv.map(part => registry.resolveTemplate(part, resolvedCtx)));
  const cwd = command.cwd
    ? (() => {
        const expanded = registry.resolveTemplate(command.cwd, resolvedCtx);
        return path.isAbsolute(expanded) ? expanded : path.resolve(record.capability_dir, expanded);
      })()
    : record.capability_dir;
  return {
    schema_version: "veripilot.capability_run.v1",
    id: record.manifest.id,
    command: commandName,
    manifest_path: record.manifest_path,
    cwd,
    argv,
    side_effects: command.side_effects || [],
    evidence: command.evidence || [],
    output_schema: command.output_schema || null
  };
}
function runCommand(record, commandName, options = {}) {
  const run = resolveCommand(record, commandName, options);
  const runId = options.runId || crypto.randomUUID();
  if (options.dryRun) {
    return { ...run, run_id: runId, dry_run: true, exit_code: 0, error: null, stdout: "", stderr: "", adapter_json: null, archived_evidence: [] };
  }
  const mutationGuard = assertMutationLock(run, options);
  const sourceRevisionBefore = run.command === "build" && options.project
    ? projectRevision.projectSourceRevision(options.project, { requestDir: options.reqDir })
    : null;
  const capture = options.capture || Boolean(run.output_schema);
  const stdio = capture ? ["ignore", "pipe", "pipe"] : "inherit";
  const result = spawnSync(run.argv[0], run.argv.slice(1), {
    cwd: run.cwd,
    encoding: "utf8",
    shell: false,
    stdio
  });
  const stdout = capture ? result.stdout || "" : "";
  const stderr = capture ? result.stderr || "" : "";
  const adapterJson = tryParseJson(stdout);
  const outputValidation = validateAdapterOutput(adapterJson, run.output_schema, run.evidence);
  const adapterExitCode = result.status == null ? 1 : result.status;
  const out = {
    ...run,
    run_id: runId,
    dry_run: false,
    adapter_exit_code: adapterExitCode,
    exit_code: adapterExitCode,
    error: result.error ? result.error.message : null,
    stdout,
    stderr,
    adapter_json: adapterJson,
    output_validation: outputValidation,
    project_source_revision: sourceRevisionBefore,
    archived_evidence: []
  };
  if (adapterExitCode === 0 && !outputValidation.ok) {
    out.exit_code = 1;
    out.error = `adapter output validation failed: ${outputValidation.errors.join("; ")}`;
  }
  const declaredStatus = String(adapterJson && adapterJson.status || "").toLowerCase();
  if (adapterExitCode === 0 && outputValidation.ok && ["failed", "blocked", "missing"].includes(declaredStatus)) {
    out.exit_code = 1;
    out.error = `adapter reported non-success status: ${declaredStatus}`;
  }
  if (adapterExitCode === 0 && outputValidation.ok && declaredStatus === "partial"
      && (mutationGuard || run.evidence.length > 0)) {
    out.exit_code = 1;
    out.error = "adapter reported partial status for a mutation/evidence-bearing command";
  }
  if (sourceRevisionBefore) {
    try {
      const sourceRevisionAfter = projectRevision.projectSourceRevision(options.project, { requestDir: options.reqDir });
      if (sourceRevisionAfter.hash !== sourceRevisionBefore.hash) {
        out.exit_code = 1;
        out.error = "project source inputs changed during build; refusing to bind produced evidence to an unstable revision";
      }
    } catch (error) {
      out.exit_code = 1;
      out.error = `project source revision could not be revalidated after build: ${error.message}`;
    }
  }
  if (options.archiveEvidence) {
    out.archived_evidence = archiveEvidence(out, options);
    const archiveFailures = out.archived_evidence.filter(item => !item.ok);
    if (adapterExitCode === 0 && outputValidation.ok && archiveFailures.length && !out.error) {
      out.exit_code = 1;
      out.error = `evidence archival failed: ${archiveFailures.map(item => item.reason || item.output || item.source).join("; ")}`;
    }
  }
  if (mutationGuard) {
    try {
      const current = projectLock.inspectLock(mutationGuard.lockRoot);
      if (current.status !== "held" || !current.lock
          || current.lock.req_id !== mutationGuard.reqId
          || current.lock.owner_token !== mutationGuard.ownerToken) {
        throw new Error("project lock changed or expired during adapter execution");
      }
    } catch (error) {
      out.exit_code = 1;
      out.error = error.message;
    }
  }
  return out;
}
function archiveEvidence(runResult, options = {}) {
  const reqDir = options.reqDir;
  if (!reqDir) throw new Error("--archive-evidence requires --req-dir");
  const adapterJson = runResult.adapter_json;
  const artifacts = adapterJson && Array.isArray(adapterJson.artifacts) ? adapterJson.artifacts : [];
  const adapterStatus = adapterJson && adapterJson.status ? String(adapterJson.status).toLowerCase() : "";
  const adapterOk = runResult.exit_code === 0
    && !runResult.error
    && (!adapterStatus || adapterStatus === "ok" || adapterStatus === "available");
  if (!adapterOk) {
    return artifacts.map(artifact => ({
      ok: false,
      type: artifact && artifact.type || null,
      source: artifact && (artifact.path || artifact.source) || null,
      milestone: normalizeMilestone(artifact && artifact.milestone || options.milestone),
      reason: `adapter did not succeed (exit_code=${runResult.exit_code}, status=${adapterStatus || "unknown"}); evidence not archived`
    }));
  }
  const archived = [];
  const requestedMilestone = normalizeMilestone(options.milestone);
  const reqRoot = fs.realpathSync(reqDir);
  for (const [artifactIndex, artifact] of artifacts.entries()) {
    const type = artifact && artifact.type;
    const sourceRaw = artifact && (artifact.path || artifact.source);
    const evidenceArgs = evidenceCommandFor(type);
    if (!evidenceArgs) {
      archived.push({ ok: false, type, source: sourceRaw || null, reason: "unsupported artifact type for auto archive" });
      continue;
    }
    if (!sourceRaw) {
      archived.push({ ok: false, type, source: null, reason: "artifact path missing" });
      continue;
    }
    const declaredMilestone = artifact && artifact.milestone ? normalizeMilestone(artifact.milestone) : requestedMilestone;
    if (declaredMilestone !== requestedMilestone) {
      archived.push({
        ok: false,
        type,
        source: sourceRaw,
        milestone: declaredMilestone,
        reason: `artifact milestone ${declaredMilestone} does not match requested milestone ${requestedMilestone}`
      });
      continue;
    }
    const source = path.isAbsolute(sourceRaw) ? path.resolve(sourceRaw) : path.resolve(runResult.cwd, sourceRaw);
    let sourceStat;
    try {
      sourceStat = fs.lstatSync(source);
    } catch {
      archived.push({ ok: false, type, source, reason: "artifact source does not exist" });
      continue;
    }
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      archived.push({ ok: false, type, source, reason: "artifact source must be a regular non-symlink file" });
      continue;
    }
    let canonicalSource;
    try {
      canonicalSource = fs.realpathSync(source);
    } catch {
      archived.push({ ok: false, type, source, reason: "artifact source could not be canonicalized" });
      continue;
    }
    const allowedRoots = [options.project, options.artifacts].filter(Boolean).flatMap(root => {
      try {
        const canonicalRoot = fs.realpathSync(root);
        return fs.statSync(canonicalRoot).isDirectory() ? [canonicalRoot] : [];
      } catch {
        return [];
      }
    });
    if (!allowedRoots.length || !allowedRoots.some(root => isInside(root, canonicalSource))) {
      archived.push({ ok: false, type, source, reason: "artifact source is outside the project and adapter artifact roots" });
      continue;
    }
    const milestone = requestedMilestone;
    const archiveId = crypto.createHash("sha256")
      .update(`${runResult.run_id || crypto.randomUUID()}\0${canonicalSource}\0${artifactIndex}`)
      .digest("hex")
      .slice(0, 12);
    const args = [path.join(__dirname, "pilot-evidence.js"), evidenceArgs.cmd, reqDir, ...evidenceArgs.flags, "--source", canonicalSource, "--milestone", milestone, "--archive-id", archiveId, "--runner-archive"];
    const r = spawnSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: false });
    const output = `${r.stdout || ""}${r.stderr || ""}`.trim();
    let destination = null;
    let archivedSha256 = null;
    let sourceSha256 = null;
    let integrityReason = null;
    if (r.status === 0) {
      try {
        const printedPath = String(r.stdout || "").trim().split(/\r?\n/).filter(Boolean).at(-1);
        if (!printedPath) throw new Error("evidence helper did not report an archived destination");
        const candidate = path.resolve(printedPath);
        const stat = fs.lstatSync(candidate);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("archived destination is not a regular non-symlink file");
        const canonicalDestination = fs.realpathSync(candidate);
        const canonicalArtifacts = fs.realpathSync(path.join(reqRoot, "artifacts"));
        if (!isInside(canonicalArtifacts, canonicalDestination)) throw new Error("archived destination escapes the request artifacts directory");
        sourceSha256 = sha256File(canonicalSource);
        archivedSha256 = sha256File(canonicalDestination);
        if (sourceSha256 !== archivedSha256) throw new Error("archived evidence hash does not match its source");
        destination = path.relative(reqRoot, canonicalDestination).replace(/\\/g, "/");
      } catch (error) {
        integrityReason = error.message;
      }
    }
    const ok = r.status === 0 && !integrityReason && Boolean(destination);
    archived.push({
      ok,
      type,
      source: canonicalSource,
      source_sha256: sourceSha256,
      destination,
      sha256: archivedSha256,
      milestone,
      reason: r.status === 0 ? integrityReason : "evidence helper failed",
      output
    });
  }
  return archived;
}
function capabilityPhase(commandName) {
  if (commandName === "build" || commandName === "create") return "build_loop";
  if (["preflight", "run", "log", "device-list", "hdc-targets", "emulator-list", "emulator-start", "emulator-stop", "screenshot", "dump-layout", "click", "click-by-layout", "swipe", "input-text", "key-event", "unlock", "aa-start"].includes(commandName)) return "qa_loop";
  return "external";
}
function adapterSummary(adapterJson) {
  if (!adapterJson || typeof adapterJson !== "object") return null;
  if (adapterJson.preflight && typeof adapterJson.preflight === "object") return adapterJson.preflight;
  if (adapterJson.ui_assertion && typeof adapterJson.ui_assertion === "object") {
    return { ui_assertion: adapterJson.ui_assertion };
  }
  if (adapterJson.installed_hap && typeof adapterJson.installed_hap === "object") {
    return { installed_hap: {
      path: adapterJson.installed_hap.path || null,
      sha256: adapterJson.installed_hap.sha256 || null
    } };
  }
  return null;
}
function recordCapabilityCall(runResult, options = {}) {
  if (!options.reqDir || runResult.dry_run) return null;
  const reqRoot = fs.realpathSync(options.reqDir);
  const dir = path.join(reqRoot, "artifacts");
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) throw new Error("artifacts directory must not be a symlink");
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
  }
  fs.mkdirSync(dir, { recursive: true });
  if (!isInside(reqRoot, fs.realpathSync(dir))) throw new Error("artifacts directory escapes request directory");
  const adapterStatus = runResult.adapter_json && runResult.adapter_json.status
    ? String(runResult.adapter_json.status)
    : "";
  const ok = runResult.exit_code === 0
    && !runResult.error
    && (!adapterStatus || /^(?:ok|available)$/i.test(adapterStatus));
  let workflowBinding = { approved_plan_hash: null, prd_hash: null, project_source_hash: null };
  const loadedState = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqRoot,
    "pilot-state.json",
    "authoritative pilot state"
  );
  const state = loadedState.exists ? loadedState.value : {};
  try {
    const prd = fs.readFileSync(path.join(reqRoot, "PRD.md"), "utf8").replace(/^\uFEFF/, "");
    const sourceRevision = runResult.project_source_revision
      || (options.project ? projectRevision.projectSourceRevision(options.project, { requestDir: options.reqDir }) : null);
    workflowBinding = {
      approved_plan_hash: state.approved_plan_hash || null,
      prd_hash: crypto.createHash("sha256").update(prd).digest("hex").slice(0, 16),
      project_source_hash: sourceRevision ? sourceRevision.hash : null,
      project_source_algorithm: sourceRevision ? sourceRevision.algorithm : null,
      project_source_file_count: sourceRevision ? sourceRevision.file_count : null
    };
  } catch {}
  const record = {
    schema_version: "veripilot.capability_call.v1",
    record_source: "capability-runner",
    run_id: runResult.run_id || options.runId || crypto.randomUUID(),
    generated_at: new Date().toISOString(),
    milestone: normalizeMilestone(options.milestone),
    phase: capabilityPhase(runResult.command),
    capability: runResult.id,
    command: runResult.command,
    status: ok ? "ok" : "failed",
    exit_code: runResult.exit_code,
    adapter_status: adapterStatus || null,
    project: options.project || "",
    workflow_binding: workflowBinding,
    artifacts_dir: options.artifacts || "",
    evidence: runResult.evidence || [],
    adapter_artifacts: runResult.adapter_json && Array.isArray(runResult.adapter_json.artifacts)
      ? runResult.adapter_json.artifacts.map(a => ({
          type: a.type || null,
          path: a.path || a.source || null,
          milestone: a.milestone || null
        }))
      : [],
    adapter_summary: adapterSummary(runResult.adapter_json),
    archived_evidence: runResult.archived_evidence || [],
    output_validation: runResult.output_validation || { ok: false, errors: ["validation not performed"] }
  };
  const out = path.join(dir, "capability-calls.jsonl");
  safeArtifacts.appendFileVerified(out, JSON.stringify(record) + "\n", "capability-calls.jsonl");
  return path.relative(reqRoot, out).replace(/\\/g, "/");
}
function runCli() {
  const [,, target, commandName, ...rest] = process.argv;
  if (!target || target === "--help" || target === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  if (!commandName) {
    console.error("capability-runner.js error: <command> required");
    process.exit(1);
  }
  const json = hasFlag(rest, "--json");
  try {
    const projectBase = workspaceConfig.resolveClaudeProjectRoot({ cwd: process.cwd() });
    const rawProject = arg(rest, "--project", "");
    const project = resolveProjectPath(rawProject, projectBase);
    const options = {
      root: arg(rest, "--root", path.resolve(__dirname, "..")),
      project,
      reqDir: resolveUserPath(arg(rest, "--req-dir", ""), projectBase),
      artifacts: resolveUserPath(arg(rest, "--artifacts", ""), projectBase),
      milestone: normalizeMilestone(arg(rest, "--milestone", "M1")),
      vars: parseVars(rest),
      dryRun: hasFlag(rest, "--dry-run"),
      capture: json || hasFlag(rest, "--capture") || hasFlag(rest, "--archive-evidence"),
      archiveEvidence: hasFlag(rest, "--archive-evidence"),
      lockToken: arg(rest, "--lock-token", "")
    };
    const record = registry.findCapability(target, { root: options.root });
    const result = runCommand(record, commandName, options);
    result.capability_call = recordCapabilityCall(result, options);
    if (json) console.log(JSON.stringify(result, null, 2));
    else if (options.dryRun) {
      console.log("VeriPilot Capability Run");
      console.log(`- id: ${result.id}`);
      console.log(`- command: ${result.command}`);
      console.log(`- cwd: ${result.cwd}`);
      console.log(`- argv: ${result.argv.join(" ")}`);
      if (result.evidence.length) console.log(`- evidence: ${result.evidence.join(", ")}`);
    } else {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.error) console.error(result.error);
    }
    process.exit(result.exit_code || 0);
  } catch (e) {
    if (json) {
      console.log(JSON.stringify({
        schema_version: "veripilot.capability_run_error.v1",
        status: "failed",
        exit_code: 1,
        error: e.message
      }, null, 2));
    } else {
      console.error("capability-runner.js error:", e.message);
    }
    process.exit(1);
  }
}

module.exports = {
  resolveCommand,
  runCommand,
  validateAdapterOutput
};

if (require.main === module) runCli();
