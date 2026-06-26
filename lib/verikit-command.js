#!/usr/bin/env node
// Resolve and run an external VeriKit CLI without making VeriPilot vendor VeriKit.
// Resolution order:
//   1. VERIKIT_CLI env var
//   2. sibling checkout: ../VeriKit/dist/verikit-cli.js
//   3. verikit on PATH
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);

const HELP = `verikit-command.js - run the external VeriKit CLI
  node lib/verikit-command.js route --task "<task>" --top 10 --compose --deep --refs 5
  node lib/verikit-command.js --resolve
  node lib/verikit-command.js --doctor

VeriPilot does not install VeriKit. Install VeriKit independently, set
VERIKIT_CLI to a verikit executable or verikit-cli.js, or keep a sibling
../VeriKit checkout during local development.`;

function existsFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function existsCommand(cmd) {
  const probe = process.platform === "win32" ? "where" : "command";
  const probeArgs = process.platform === "win32" ? [cmd] : ["-v", cmd];
  const result = spawnSync(probe, probeArgs, { encoding: "utf8", stdio: "ignore", shell: process.platform !== "win32" });
  return result.status === 0;
}

function candidateFromEnv() {
  const raw = process.env.VERIKIT_CLI;
  if (!raw) return null;
  const resolved = path.resolve(raw);
  if (existsFile(resolved)) {
    return { kind: resolved.endsWith(".js") ? "node-script" : "executable", path: resolved, source: "VERIKIT_CLI" };
  }
  return { kind: "command", path: raw, source: "VERIKIT_CLI" };
}

function resolveVeriKit() {
  const candidates = [];
  const envCandidate = candidateFromEnv();
  if (envCandidate) candidates.push(envCandidate);
  candidates.push({
    kind: "node-script",
    path: path.resolve(root, "..", "VeriKit", "dist", "verikit-cli.js"),
    source: "sibling ../VeriKit"
  });
  candidates.push({ kind: "command", path: "verikit", source: "PATH" });

  for (const c of candidates) {
    if (c.kind === "node-script" && existsFile(c.path)) return c;
    if (c.kind === "executable" && existsFile(c.path)) return c;
    if (c.kind === "command" && existsCommand(c.path)) return c;
  }
  return null;
}
function packageVersionNear(file) {
  if (!file) return null;
  let dir = existsFile(file) ? path.dirname(file) : root;
  for (let i = 0; i < 5; i++) {
    const pkg = path.join(dir, "package.json");
    if (existsFile(pkg)) {
      try { return JSON.parse(fs.readFileSync(pkg, "utf8")).version || null; }
      catch { return null; }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
function commandVersion(resolved) {
  if (!resolved) return null;
  const local = resolved.kind === "node-script" || resolved.kind === "executable"
    ? packageVersionNear(resolved.path)
    : null;
  if (local) return local;
  const command = resolved.kind === "node-script" ? process.execPath : resolved.path;
  const commandArgs = resolved.kind === "node-script" ? [resolved.path, "--version"] : ["--version"];
  const r = spawnSync(command, commandArgs, { encoding: "utf8", shell: false, timeout: 3000 });
  if (r.status === 0) return `${r.stdout || r.stderr || ""}`.trim().split(/\r?\n/)[0] || null;
  return null;
}

if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}

const resolved = resolveVeriKit();
if (args.includes("--resolve")) {
  if (!resolved) {
    console.error("VeriKit CLI not found. Install VeriKit independently or set VERIKIT_CLI.");
    process.exit(1);
  }
  console.log(`${resolved.source}: ${resolved.path}`);
  process.exit(0);
}

if (args.includes("--doctor")) {
  const out = {
    schema_version: "veripilot.adapter_doctor.v1",
    status: resolved ? "available" : "missing",
    adapter_version: null,
    tools: resolved ? [{
      name: "VeriKit CLI",
      path: resolved.path,
      version: commandVersion(resolved),
      status: "available",
      source: resolved.source
    }] : [],
    errors: resolved ? [] : ["VeriKit CLI not found. Install VeriKit independently or set VERIKIT_CLI."],
    warnings: []
  };
  console.log(JSON.stringify(out, null, 2));
  process.exit(resolved ? 0 : 1);
}

if (!resolved) {
  console.error("VeriKit CLI not found.");
  console.error("Install VeriKit independently, keep ../VeriKit next to this repo, or set VERIKIT_CLI.");
  process.exit(127);
}

const command = resolved.kind === "node-script" ? process.execPath : resolved.path;
const commandArgs = resolved.kind === "node-script" ? [resolved.path, ...args] : args;
const result = spawnSync(command, commandArgs, { stdio: "inherit", shell: false });
if (result.error) {
  console.error(`failed to run VeriKit CLI (${resolved.source}): ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status == null ? 1 : result.status);
