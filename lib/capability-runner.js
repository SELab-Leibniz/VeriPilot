#!/usr/bin/env node
// capability-runner.js - execute a declared external adapter command.
// Exit code mirrors the adapter command unless input validation fails first.
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const registry = require("./capability-registry.js");
const workspaceConfig = require("./workspace-config.js");

const HELP = `capability-runner.js - run a VeriPilot external capability command
  node lib/capability-runner.js <capability-id|manifest> <command> [--root <dir>] [--project <dir>] [--req-dir <dir>] [--artifacts <dir>] [--milestone M1] [--archive-evidence] [--var k=v] [--dry-run] [--json]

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
    signed_hap: { cmd: "copy", flags: ["--type", "signed_hap"] },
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
    evidence: command.evidence || []
  };
}
function runCommand(record, commandName, options = {}) {
  const run = resolveCommand(record, commandName, options);
  if (options.dryRun) {
    return { ...run, dry_run: true, exit_code: 0, error: null, stdout: "", stderr: "", adapter_json: null, archived_evidence: [] };
  }
  const stdio = options.capture ? ["ignore", "pipe", "pipe"] : "inherit";
  const result = spawnSync(run.argv[0], run.argv.slice(1), {
    cwd: run.cwd,
    encoding: "utf8",
    shell: false,
    stdio
  });
  const stdout = options.capture ? result.stdout || "" : "";
  const stderr = options.capture ? result.stderr || "" : "";
  const adapterJson = tryParseJson(stdout);
  const out = {
    ...run,
    dry_run: false,
    exit_code: result.status == null ? 1 : result.status,
    error: result.error ? result.error.message : null,
    stdout,
    stderr,
    adapter_json: adapterJson,
    archived_evidence: []
  };
  if (options.archiveEvidence) out.archived_evidence = archiveEvidence(out, options);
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
  for (const artifact of artifacts) {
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
    const source = path.isAbsolute(sourceRaw) ? sourceRaw : path.resolve(runResult.cwd, sourceRaw);
    const milestone = normalizeMilestone(artifact.milestone || options.milestone);
    const args = [path.join(__dirname, "pilot-evidence.js"), evidenceArgs.cmd, reqDir, ...evidenceArgs.flags, "--source", source, "--milestone", milestone];
    const r = spawnSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: false });
    archived.push({
      ok: r.status === 0,
      type,
      source,
      milestone,
      output: `${r.stdout || ""}${r.stderr || ""}`.trim()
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
  return null;
}
function recordCapabilityCall(runResult, options = {}) {
  if (!options.reqDir || runResult.dry_run) return null;
  const dir = path.join(options.reqDir, "artifacts");
  fs.mkdirSync(dir, { recursive: true });
  const adapterStatus = runResult.adapter_json && runResult.adapter_json.status
    ? String(runResult.adapter_json.status)
    : "";
  const ok = runResult.exit_code === 0
    && !runResult.error
    && (!adapterStatus || /^ok|available$/i.test(adapterStatus));
  const record = {
    schema_version: "veripilot.capability_call.v1",
    generated_at: new Date().toISOString(),
    milestone: normalizeMilestone(options.milestone),
    phase: capabilityPhase(runResult.command),
    capability: runResult.id,
    command: runResult.command,
    status: ok ? "ok" : "failed",
    exit_code: runResult.exit_code,
    adapter_status: adapterStatus || null,
    project: options.project || "",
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
    archived_evidence: runResult.archived_evidence || []
  };
  const out = path.join(dir, "capability-calls.jsonl");
  fs.appendFileSync(out, JSON.stringify(record) + "\n");
  return path.relative(options.reqDir, out).replace(/\\/g, "/");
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
    const pathBase = project || projectBase;
    const options = {
      root: arg(rest, "--root", path.resolve(__dirname, "..")),
      project,
      reqDir: resolveUserPath(arg(rest, "--req-dir", ""), pathBase),
      artifacts: resolveUserPath(arg(rest, "--artifacts", ""), pathBase),
      milestone: normalizeMilestone(arg(rest, "--milestone", "M1")),
      vars: parseVars(rest),
      dryRun: hasFlag(rest, "--dry-run"),
      capture: json || hasFlag(rest, "--capture") || hasFlag(rest, "--archive-evidence"),
      archiveEvidence: hasFlag(rest, "--archive-evidence")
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
    }
    process.exit(result.exit_code || 0);
  } catch (e) {
    console.error("capability-runner.js error:", e.message);
    process.exit(1);
  }
}

module.exports = {
  resolveCommand,
  runCommand
};

if (require.main === module) runCli();
