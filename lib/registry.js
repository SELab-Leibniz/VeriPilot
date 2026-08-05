#!/usr/bin/env node
// registry.js — VeriPilotWorkspace requirement registry.
const fs = require("fs");
const path = require("path");
const workspaceConfig = require("./workspace-config.js");
const safeArtifacts = require("./safe-artifacts.js");

const HELP = `registry.js — VeriPilotWorkspace requirement registry
  init [--workspace <dir>]                    rebuild registry.json
  list [--workspace <dir>]                    list requirements
  set <req-id> <field> <value> [--workspace <dir>]`;

function parseArgs(args) {
  const positional = [];
  let workspace = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--workspace") {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error("--workspace requires a directory");
      workspace = path.resolve(args[i + 1]);
      i += 1;
      continue;
    }
    if (args[i].startsWith("--")) throw new Error(`unknown option: ${args[i]}`);
    positional.push(args[i]);
  }
  return { workspace: workspace || workspaceConfig.resolveWorkspaceRoot(), positional };
}

function regPath(workspace) {
  return path.join(workspace, "registry.json");
}
function readReg(workspace) {
  let stat;
  try { stat = fs.lstatSync(workspace); }
  catch (error) {
    if (error && error.code === "ENOENT") return { requirements: [] };
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("workspace must be a regular non-symlink directory");
  const loaded = safeArtifacts.readJsonObjectIfExists(regPath(workspace), "workspace registry");
  if (!loaded.exists) return { requirements: [] };
  if (!Array.isArray(loaded.value.requirements)) throw new Error("workspace registry requirements must be an array");
  return loaded.value;
}
function readRequirementState(dir, name) {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(dir, name, name);
  return loaded.exists ? loaded.value : null;
}
function writeReg(workspace, registry) {
  fs.mkdirSync(workspace, { recursive: true });
  const root = safeArtifacts.requestRoot(workspace);
  safeArtifacts.writeFileAtomic(path.join(root, "registry.json"), JSON.stringify(registry, null, 2) + "\n");
}
function titleFrom(dir) {
  const loaded = safeArtifacts.readRequestRootFileIfExists(dir, "IR.md", "IR.md");
  if (!loaded.exists) return path.basename(dir);
  const match = loaded.text.match(/原始需求[^:：]*[:：]\s*(.+)/)
    || loaded.text.match(/^# IR[^\n]*\n+[-*\s]*(.+)/m)
    || loaded.text.match(/^#\s+(.+)$/m);
  return match ? match[1].trim().slice(0, 50) : path.basename(dir);
}
function isRequirementDir(dir) {
  let found = false;
  for (const marker of ["IR.md", "state.json", "pilot-state.json", "PilotPlan.md", "PRD.md"]) {
    try {
      const stat = fs.lstatSync(path.join(dir, marker));
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`${marker} must be a regular non-symlink file`);
      if (Number(stat.nlink) !== 1) throw new Error(`${marker} must have exactly one hard link`);
      found = true;
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
  }
  return found;
}
function latestTimestamp(...values) {
  return values.filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null;
}
function requirementRecord(dir, name, old = {}) {
  const legacy = readRequirementState(dir, "state.json") || {};
  const pilot = readRequirementState(dir, "pilot-state.json") || {};
  const ir = readRequirementState(dir, "ir-state.json") || {};
  const pilotStatus = pilot.stage || pilot.gate_status || null;
  const irStatus = ir.confirmation_status || ir.review_status || null;
  return {
    req_id: name,
    type: legacy.type || old.type || "?",
    title: titleFrom(dir),
    status: pilotStatus || legacy.status || irStatus || old.status || "unknown",
    phase: pilot.current_loop || legacy.phase || old.phase || "?",
    target_project: pilot.project || pilot.target_project || legacy.target_project || ir.target_project || old.target_project || null,
    ephemeral: old.ephemeral === true,
    updated_at: latestTimestamp(pilot.updated_at, legacy.updated_at, ir.updated_at, old.updated_at),
    state_source: pilotStatus || pilot.current_loop ? "pilot-state.json" : Object.keys(legacy).length ? "state.json" : Object.keys(ir).length ? "ir-state.json" : "registry"
  };
}
function rebuild(workspace) {
  fs.mkdirSync(workspace, { recursive: true });
  workspace = safeArtifacts.requestRoot(workspace);
  const previous = readReg(workspace);
  const directories = fs.readdirSync(workspace, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== "archive")
    .map(entry => entry.name)
    .filter(name => isRequirementDir(path.join(workspace, name)));
  const requirements = directories.map(name => {
    const old = previous.requirements.find(item => item.req_id === name) || {};
    return requirementRecord(path.join(workspace, name), name, old);
  });
  const registry = { updated_at: new Date().toISOString(), requirements };
  writeReg(workspace, registry);
  return registry;
}
function parseValue(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  return value;
}
function setField(workspace, reqId, field, value) {
  if (!reqId || !field || value === undefined) throw new Error("set requires <req-id> <field> <value>");
  if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(field)) throw new Error(`invalid field: ${field}`);
  workspace = safeArtifacts.requestRoot(workspace);
  const registry = readReg(workspace);
  const requirement = registry.requirements.find(item => item.req_id === reqId);
  if (!requirement) throw new Error(`not found: ${reqId}`);
  requirement[field] = parseValue(value);
  registry.updated_at = new Date().toISOString();
  writeReg(workspace, registry);
  return requirement;
}
function runCli(argv = process.argv.slice(2)) {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return 0;
  }
  const parsed = parseArgs(args);
  if (cmd === "init") {
    if (parsed.positional.length) throw new Error("init accepts only --workspace");
    const registry = rebuild(parsed.workspace);
    console.log(`registry: ${registry.requirements.length} requirement(s) -> ${regPath(parsed.workspace)}`);
    return 0;
  }
  if (cmd === "list") {
    if (parsed.positional.length) throw new Error("list accepts only --workspace");
    const registry = readReg(parsed.workspace);
    for (const requirement of registry.requirements) {
      console.log(`${requirement.req_id}\t${requirement.type}\t${requirement.status}/${requirement.phase}\t${requirement.ephemeral ? "[ephemeral]" : ""}\t${requirement.title}`);
    }
    console.log(`total: ${registry.requirements.length}`);
    return 0;
  }
  if (cmd === "set") {
    if (parsed.positional.length !== 3) throw new Error("set requires <req-id> <field> <value>");
    const [reqId, field, value] = parsed.positional;
    setField(parsed.workspace, reqId, field, value);
    console.log(`${reqId}.${field} = ${value}`);
    return 0;
  }
  throw new Error(`unknown command: ${cmd}`);
}

module.exports = {
  parseArgs,
  rebuild,
  requirementRecord,
  runCli,
  setField
};

if (require.main === module) {
  try { process.exitCode = runCli(); }
  catch (error) {
    console.error("registry.js error:", error.message);
    process.exitCode = 1;
  }
}
