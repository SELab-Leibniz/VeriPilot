#!/usr/bin/env node
// Cross-platform post-install doctor for VeriPilot.
// Checks the two required external capabilities: VeriKit and DevEco CLI.
const { spawnSync } = require("child_process");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

const HELP = `veripilot-doctor.js - VeriPilot post-install dependency check
  node lib/veripilot-doctor.js [--json]

Checks:
  - VeriKit CLI: VeriKit Claude plugin, VERIKIT_CLI, sibling ../VeriKit, or verikit on PATH.
  - DevEco Studio: DEVECO_STUDIO_HOME, DEVECO_HOME, or the default install path.
  - DevEco CLI: devecocli/devecocli.cmd via deveco.cli adapter doctor.

Install hints:
  - DevEco Studio: install DevEco Studio 6.1+ or set DEVECO_STUDIO_HOME.
  - DevEco CLI: run npm install -g @deveco/deveco-cli@latest, use npm.cmd on Windows PowerShell if npm.ps1 is broken, or set DEVECOCLI.
  - VeriKit: install the VeriKit Claude plugin, set VERIKIT_CLI, or keep a sibling ../VeriKit checkout.`;

function runNode(args) {
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"]
  });
  return {
    exit_code: r.status == null ? 1 : r.status,
    error: r.error ? r.error.message : null,
    stdout: r.stdout || "",
    stderr: r.stderr || ""
  };
}
function parseJson(text) {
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
function toolByName(tools, name) {
  return (tools || []).find(tool => String(tool.name || "").toLowerCase() === name.toLowerCase()) || null;
}
function summarizeVerikit(run) {
  const json = parseJson(run.stdout);
  const tool = json && json.tools ? json.tools[0] : null;
  const ok = Boolean(run.exit_code === 0 && json && json.status === "available" && tool && String(tool.version || "").trim());
  return {
    status: ok ? "available" : "missing",
    ok,
    path: tool && tool.path || null,
    version: tool && tool.version || null,
    source: tool && tool.source || null,
    install_hint: ok ? null : "Install the VeriKit Claude plugin (`/plugin install verikit@verikit-local`), set VERIKIT_CLI to the CLI path, keep ../VeriKit next to this repo, or put verikit on PATH.",
    raw: json || { stdout: run.stdout.trim(), stderr: run.stderr.trim(), error: run.error }
  };
}
function summarizeDeveco(run) {
  const wrapper = parseJson(run.stdout);
  const json = wrapper && wrapper.adapter_json ? wrapper.adapter_json : wrapper;
  const tools = json && json.tools || [];
  const studio = toolByName(tools, "DevEco Studio");
  const devecocli = toolByName(tools, "devecocli");
  const sdk = toolByName(tools, "HarmonyOS SDK");
  const hdc = toolByName(tools, "hdc");
  const commands = devecocli && Array.isArray(devecocli.commands) ? devecocli.commands : [];
  const requiredCommands = ["create", "build", "run"];
  const commandSurfaceReady = requiredCommands.every(command => commands.includes(command));
  const studioOk = Boolean(studio && ["available", "ok"].includes(String(studio.status || "available").toLowerCase()));
  const ok = run.exit_code === 0
    && devecocli
    && devecocli.status === "available"
    && String(devecocli.version || "").trim()
    && commandSurfaceReady;
  return {
    status: ok ? "available" : devecocli ? "partial" : json && json.status || "missing",
    ok: Boolean(ok),
    path: devecocli && devecocli.path || null,
    version: devecocli && devecocli.version || null,
    commands,
    studio: {
      status: studio ? studio.status || "available" : "missing",
      ok: studioOk,
      path: studio && studio.path || null,
      install_hint: studioOk ? null : "Install DevEco Studio 6.1+ or set DEVECO_STUDIO_HOME to the DevEco Studio directory."
    },
    sdk_api_version: sdk && sdk.api_version || null,
    hdc: hdc ? { path: hdc.path || null, status: hdc.status || null } : null,
    install_hint: ok ? null : "Install a runnable @deveco/deveco-cli that reports a version and create/build/run commands, or set DEVECOCLI to that executable.",
    raw: json || { stdout: run.stdout.trim(), stderr: run.stderr.trim(), error: run.error }
  };
}
function overallStatus(verikit, studio, deveco) {
  if (verikit.ok && studio.ok && deveco.ok) return "ok";
  if (verikit.ok || studio.ok || deveco.ok) return "blocked";
  return "missing";
}
function printText(out) {
  console.log("VeriPilot Doctor");
  console.log(`- status: ${out.status}`);
  console.log(`- host: ${out.host.os} ${out.host.arch}`);
  console.log(`- node: ${out.host.node}`);
  console.log("");
  console.log(`VeriKit: ${out.verikit.status}`);
  if (out.verikit.path) console.log(`- path: ${out.verikit.path}`);
  if (out.verikit.version) console.log(`- version: ${out.verikit.version}`);
  if (out.verikit.source) console.log(`- source: ${out.verikit.source}`);
  if (out.verikit.install_hint) console.log(`- install: ${out.verikit.install_hint}`);
  console.log("");
  console.log(`DevEco Studio: ${out.deveco_studio.status}`);
  if (out.deveco_studio.path) console.log(`- path: ${out.deveco_studio.path}`);
  if (out.deveco_studio.install_hint) console.log(`- install: ${out.deveco_studio.install_hint}`);
  console.log("");
  console.log(`DevEco CLI: ${out.deveco_cli.status}`);
  if (out.deveco_cli.path) console.log(`- path: ${out.deveco_cli.path}`);
  if (out.deveco_cli.version) console.log(`- version: ${out.deveco_cli.version}`);
  if (out.deveco_cli.commands.length) console.log(`- commands: ${out.deveco_cli.commands.join(", ")}`);
  if (out.deveco_cli.sdk_api_version) console.log(`- SDK API: ${out.deveco_cli.sdk_api_version}`);
  if (out.deveco_cli.hdc && out.deveco_cli.hdc.path) console.log(`- hdc: ${out.deveco_cli.hdc.path}`);
  if (out.deveco_cli.install_hint) console.log(`- install: ${out.deveco_cli.install_hint}`);
  if (out.remediation.length) {
    console.log("");
    console.log("Next steps:");
    for (const item of out.remediation) console.log(`- ${item}`);
  }
}

function runCli(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  const verikitRun = runNode(["lib/verikit-command.js", "--doctor"]);
  const devecoRun = runNode(["lib/capability-runner.js", "deveco.cli", "doctor", "--json"]);
  const verikit = summarizeVerikit(verikitRun);
  const deveco = summarizeDeveco(devecoRun);
  const out = {
    schema_version: "veripilot.doctor.v1",
    status: overallStatus(verikit, deveco.studio, deveco),
    host: {
      os: process.platform,
      arch: process.arch,
      node: process.version
    },
    verikit,
    deveco_studio: deveco.studio,
    deveco_cli: deveco,
    remediation: [
      ...(verikit.ok ? [] : [verikit.install_hint]),
      ...(deveco.studio.ok ? [] : [deveco.studio.install_hint]),
      ...(deveco.ok ? [] : [deveco.install_hint])
    ]
  };
  if (argv.includes("--json")) console.log(JSON.stringify(out, null, 2));
  else printText(out);
  return out.status === "ok" ? 0 : 1;
}

module.exports = {
  overallStatus,
  runCli,
  summarizeDeveco,
  summarizeVerikit
};

if (require.main === module) process.exitCode = runCli();
