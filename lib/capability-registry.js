#!/usr/bin/env node
// capability-registry.js - discover and validate external VeriPilot adapters.
// Exit 0 = command succeeded, 1 = invalid input or missing capability.
const fs = require("fs");
const path = require("path");

const SCHEMA_VERSION = "veripilot.capability.v1";
const DISCOVERY_ENV = "VERIPILOT_CAPABILITY_PATHS";
const MANIFEST_NAME = "veripilot.capability.json";
const MAX_SCAN_DEPTH = 3;
const ID_RE = /^[a-z][a-z0-9.-]*$/;
const COMMAND_RE = /^[a-z][a-z0-9_-]*$/;
const OUTPUT_SCHEMAS = new Set(["veripilot.adapter_result.v1", "veripilot.adapter_doctor.v1"]);
const SIDE_EFFECTS = new Set(["read_project", "write_project", "write_project_build_cache", "write_artifacts", "device_io"]);
const EVIDENCE_TYPES = new Set([
  "hap_artifact",
  "build_log",
  "verify_output",
  "app_screenshot",
  "test_results"
]);

const HELP = `capability-registry.js - VeriPilot external capability registry
  node lib/capability-registry.js list [--root <dir>] [--json]
  node lib/capability-registry.js validate <manifest>
  node lib/capability-registry.js doctor <capability-id|manifest> [--root <dir>] [--json]
  node lib/capability-registry.js resolve <capability-id> [--root <dir>] [--json]

Discovery order:
  1. ${DISCOVERY_ENV} entries (path-delimited files or directories)
  2. <root>/capabilities
  3. <root>/adapters

Manifests use schema_version ${SCHEMA_VERSION}. Adapters stay external; this
registry only checks their contract and local availability.`;

function repoRoot() {
  return path.resolve(__dirname, "..");
}
function now() {
  return new Date().toISOString();
}
function hasFlag(rest, name) {
  return rest.includes(name);
}
function arg(rest, name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] ? rest[i + 1] : fallback;
}
function unique(items) {
  return [...new Set(items)];
}
function splitEnvPaths(raw) {
  return String(raw || "")
    .split(path.delimiter)
    .map(s => s.trim())
    .filter(Boolean);
}
function existsFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}
function existsDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}
function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}
function looksLikeManifest(file) {
  return path.basename(file) === MANIFEST_NAME || /\.capability\.json$/i.test(file);
}
function scanForManifests(dir, depth = MAX_SCAN_DEPTH, out = []) {
  if (depth < 0 || !existsDir(dir)) return out;
  const direct = path.join(dir, MANIFEST_NAME);
  if (existsFile(direct)) out.push(direct);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if ([".git", "node_modules", "oh_modules", "build", ".hvigor"].includes(entry.name)) continue;
    scanForManifests(path.join(dir, entry.name), depth - 1, out);
  }
  return out;
}
function manifestsFromPath(raw) {
  const p = path.resolve(raw);
  if (existsFile(p) && looksLikeManifest(p)) return [p];
  if (existsDir(p)) return scanForManifests(p);
  return [];
}
function defaultSearchRoots(root = repoRoot()) {
  return [path.join(root, "capabilities"), path.join(root, "adapters")];
}
function discoverManifestPaths(options = {}) {
  const root = path.resolve(options.root || repoRoot());
  const candidates = [
    ...splitEnvPaths(process.env[DISCOVERY_ENV]),
    ...defaultSearchRoots(root)
  ];
  return unique(candidates.flatMap(manifestsFromPath)).sort();
}
function contextFor(record, options = {}) {
  return {
    veripilot_root: path.resolve(options.root || repoRoot()),
    capability_dir: record.capability_dir,
    manifest_path: record.manifest_path,
    project: options.project || "",
    req_dir: options.reqDir || "",
    artifacts: options.artifacts || "",
    cwd: process.cwd(),
    vars: options.vars || {}
  };
}
function resolveTemplate(value, ctx) {
  return String(value).replace(/\$\{([A-Za-z0-9_.-]+)\}/g, (match, key) => {
    if (key.startsWith("env.")) {
      const name = key.slice(4);
      if (process.env[name] !== undefined) return process.env[name];
      throw new Error(`missing environment variable for ${match}`);
    }
    if (ctx.vars && Object.prototype.hasOwnProperty.call(ctx.vars, key)) return ctx.vars[key];
    if (Object.prototype.hasOwnProperty.call(ctx, key) && ctx[key] !== undefined && ctx[key] !== "") return ctx[key];
    throw new Error(`missing template value for ${match}`);
  });
}
function resolvePathLike(value, baseDir, ctx) {
  const expanded = resolveTemplate(value, ctx);
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
}
function loadManifestFile(file) {
  const manifestPath = path.resolve(file);
  const manifest = readJsonFile(manifestPath);
  return {
    manifest,
    manifest_path: manifestPath,
    capability_dir: path.dirname(manifestPath)
  };
}
function discoverCapabilities(options = {}) {
  return discoverManifestPaths(options).map(loadManifestFile);
}
function validateManifest(manifest) {
  const errors = [];
  const warnings = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { ok: false, errors: ["manifest must be a JSON object"], warnings };
  }
  if (manifest.schema_version !== SCHEMA_VERSION) errors.push(`schema_version must be ${SCHEMA_VERSION}`);
  if (!ID_RE.test(String(manifest.id || ""))) errors.push("id must match /^[a-z][a-z0-9.-]*$/");
  if (!String(manifest.name || "").trim()) errors.push("name is required");
  if (!String(manifest.version || "").trim()) errors.push("version is required");
  if (!String(manifest.kind || "").trim()) errors.push("kind is required");
  if (manifest.discovery !== undefined && !Array.isArray(manifest.discovery)) errors.push("discovery must be an array");
  for (const [i, entry] of (manifest.discovery || []).entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`discovery[${i}] must be an object`);
      continue;
    }
    if (!entry.env && !entry.path && !entry.path_hint) errors.push(`discovery[${i}] must define env, path, or path_hint`);
    if (entry.expects !== undefined && !Array.isArray(entry.expects)) errors.push(`discovery[${i}].expects must be an array`);
  }
  if (!manifest.commands || typeof manifest.commands !== "object" || Array.isArray(manifest.commands)) {
    errors.push("commands object is required");
  } else {
    for (const [name, command] of Object.entries(manifest.commands)) {
      if (!COMMAND_RE.test(name)) errors.push(`command name is invalid: ${name}`);
      if (!command || typeof command !== "object" || Array.isArray(command)) {
        errors.push(`commands.${name} must be an object`);
        continue;
      }
      if (!Array.isArray(command.argv) || command.argv.length === 0) {
        errors.push(`commands.${name}.argv must be a non-empty array`);
      } else if (command.argv.some(v => typeof v !== "string" || !v.trim())) {
        errors.push(`commands.${name}.argv entries must be non-empty strings`);
      }
      if (command.side_effects !== undefined && !Array.isArray(command.side_effects)) {
        errors.push(`commands.${name}.side_effects must be an array`);
      }
      for (const effect of command.side_effects || []) {
        if (typeof effect !== "string" || !SIDE_EFFECTS.has(effect)) errors.push(`commands.${name}.side_effects has unknown value: ${String(effect)}`);
      }
      if (["create", "build", "clean", "run"].includes(name)
          && !(command.side_effects || []).some(effect => ["write_project", "write_project_build_cache"].includes(effect))) {
        errors.push(`commands.${name} must declare write_project or write_project_build_cache`);
      }
      if (command.evidence !== undefined && !Array.isArray(command.evidence)) {
        errors.push(`commands.${name}.evidence must be an array`);
      }
      for (const evidence of command.evidence || []) {
        if (!EVIDENCE_TYPES.has(evidence)) errors.push(`commands.${name}.evidence has unknown type: ${evidence}`);
      }
      if (command.output_schema !== undefined && !OUTPUT_SCHEMAS.has(command.output_schema)) {
        errors.push(`commands.${name}.output_schema is unsupported: ${command.output_schema}`);
      }
      if ((command.evidence || []).length && command.output_schema !== "veripilot.adapter_result.v1") {
        errors.push(`commands.${name} with declared evidence must use output_schema veripilot.adapter_result.v1`);
      }
      if (name === "build" && command.output_schema !== "veripilot.adapter_result.v1") {
        errors.push("commands.build must use output_schema veripilot.adapter_result.v1");
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}
function discoveryBase(entry, ctx) {
  if (entry.env) {
    const envValue = process.env[entry.env];
    if (!envValue) return { ok: false, base: null, reason: `env ${entry.env} is not set` };
    return { ok: true, base: path.resolve(envValue), source: `env:${entry.env}` };
  }
  const raw = entry.path || entry.path_hint;
  const base = resolvePathLike(raw, ctx.capability_dir, ctx);
  return { ok: true, base, source: entry.path ? "path" : "path_hint" };
}
function doctor(record, options = {}) {
  const checked = validateManifest(record.manifest);
  const out = {
    schema_version: "veripilot.capability_doctor.v1",
    generated_at: now(),
    id: record.manifest && record.manifest.id || null,
    manifest_path: record.manifest_path,
    status: checked.ok ? "manifest_only" : "invalid",
    errors: checked.errors,
    warnings: checked.warnings,
    checks: []
  };
  if (!checked.ok) return out;
  const ctx = contextFor(record, options);
  const discovery = record.manifest.discovery || [];
  if (!discovery.length) return out;
  for (const entry of discovery) {
    let check;
    try {
      const base = discoveryBase(entry, ctx);
      if (!base.ok) {
        check = { ok: false, source: entry.env ? `env:${entry.env}` : "path", base: null, missing: [], reason: base.reason };
      } else {
        const missing = [];
        const expects = entry.expects || [];
        if (!fs.existsSync(base.base)) missing.push(base.base);
        for (const expected of expects) {
          const p = resolvePathLike(expected, base.base, ctx);
          if (!fs.existsSync(p)) missing.push(p);
        }
        check = {
          ok: missing.length === 0,
          source: base.source,
          base: base.base,
          missing,
          reason: missing.length ? "expected path(s) missing" : "available"
        };
      }
    } catch (e) {
      check = { ok: false, source: "template", base: null, missing: [], reason: e.message };
    }
    out.checks.push(check);
  }
  out.status = out.checks.some(c => c.ok) ? "available" : "missing";
  return out;
}
function findCapability(target, options = {}) {
  if (target && (existsFile(target) || existsDir(target))) {
    const manifests = manifestsFromPath(target);
    if (manifests.length !== 1) throw new Error(`expected exactly one manifest at ${target}, found ${manifests.length}`);
    return loadManifestFile(manifests[0]);
  }
  const found = discoverCapabilities(options).filter(record => record.manifest.id === target);
  if (found.length > 1) throw new Error(`multiple capabilities found for id: ${target}`);
  if (!found.length) throw new Error(`capability not found: ${target}`);
  return found[0];
}

function printValidation(record) {
  const checked = validateManifest(record.manifest);
  for (const w of checked.warnings) console.log(`WARN ${w}`);
  for (const e of checked.errors) console.log(`FAIL ${e}`);
  console.log(checked.ok ? "capability-registry: VALID" : `capability-registry: ${checked.errors.length} FAIL`);
  return checked.ok;
}
function runCli() {
  const [,, cmd, target, ...rest] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  const optionArgs = cmd === "list" ? [target, ...rest].filter(Boolean) : rest;
  const options = { root: arg(optionArgs, "--root", repoRoot()) };
  const json = hasFlag(optionArgs, "--json");
  try {
    if (cmd === "list") {
      const records = discoverCapabilities(options);
      const items = records.map(record => {
        const d = doctor(record, options);
        return {
          id: record.manifest.id,
          name: record.manifest.name,
          version: record.manifest.version,
          kind: record.manifest.kind,
          status: d.status,
          manifest_path: record.manifest_path
        };
      });
      if (json) console.log(JSON.stringify({ schema_version: "veripilot.capability_list.v1", capabilities: items }, null, 2));
      else {
        for (const item of items) console.log(`${item.id}\t${item.version}\t${item.status}\t${item.kind}\t${item.manifest_path}`);
        console.log(`total: ${items.length}`);
      }
      return;
    }
    if (cmd === "validate") {
      if (!target) throw new Error("validate requires <manifest>");
      const ok = printValidation(loadManifestFile(target));
      process.exit(ok ? 0 : 1);
    }
    if (cmd === "doctor") {
      if (!target) throw new Error("doctor requires <capability-id|manifest>");
      const record = findCapability(target, options);
      const out = doctor(record, options);
      if (json) console.log(JSON.stringify(out, null, 2));
      else {
        console.log("VeriPilot Capability Doctor");
        console.log(`- id: ${out.id}`);
        console.log(`- status: ${out.status}`);
        console.log(`- manifest: ${out.manifest_path}`);
        for (const check of out.checks) console.log(`- ${check.ok ? "PASS" : "FAIL"} ${check.source}: ${check.reason}${check.base ? " (" + check.base + ")" : ""}`);
        for (const e of out.errors) console.log(`- ERROR: ${e}`);
        for (const w of out.warnings) console.log(`- WARN: ${w}`);
      }
      process.exit(["available", "manifest_only"].includes(out.status) ? 0 : 1);
    }
    if (cmd === "resolve") {
      if (!target) throw new Error("resolve requires <capability-id>");
      const record = findCapability(target, options);
      const checked = validateManifest(record.manifest);
      const out = {
        schema_version: "veripilot.capability_resolve.v1",
        id: record.manifest.id,
        manifest_path: record.manifest_path,
        capability_dir: record.capability_dir,
        ok: checked.ok,
        errors: checked.errors,
        warnings: checked.warnings
      };
      if (json) console.log(JSON.stringify(out, null, 2));
      else console.log(record.manifest_path);
      process.exit(checked.ok ? 0 : 1);
    }
    throw new Error(`unknown command: ${cmd}`);
  } catch (e) {
    console.error("capability-registry.js error:", e.message);
    process.exit(1);
  }
}

module.exports = {
  SCHEMA_VERSION,
  DISCOVERY_ENV,
  EVIDENCE_TYPES: [...EVIDENCE_TYPES],
  SIDE_EFFECTS: [...SIDE_EFFECTS],
  discoverCapabilities,
  discoverManifestPaths,
  doctor,
  findCapability,
  loadManifestFile,
  resolveTemplate,
  validateManifest
};

if (require.main === module) runCli();
