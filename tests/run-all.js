#!/usr/bin/env node
const { spawnSync } = require("child_process");
const fs = require("fs");

const jsTests = [
  "tests/workspace-config-test.js",
  "tests/verikit-command-test.js",
  "tests/deveco-cli-adapter-test.js",
  "tests/pilot-protocol-test.js",
  "tests/pilot-protocol-integration-test.js"
];

function run(command, args, label) {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    stdio: "inherit",
    shell: false
  });
  return result.status == null ? 1 : result.status;
}

function commandExists(command) {
  if (!command) return false;
  if (/[\\/]/.test(command)) return fs.existsSync(command);
  const quote = value => `'${String(value).replace(/'/g, "'\\''")}'`;
  const probe = process.platform === "win32" ? "where.exe" : "sh";
  const args = process.platform === "win32" ? [command] : ["-c", `command -v ${quote(command)}`];
  const result = spawnSync(probe, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: "ignore",
    shell: false
  });
  return result.status === 0;
}

function resolvePowerShell() {
  if (process.env.POWERSHELL && commandExists(process.env.POWERSHELL)) return process.env.POWERSHELL;
  if (commandExists("pwsh")) return "pwsh";
  if (commandExists("powershell")) return "powershell";
  return null;
}

let failures = 0;

for (const test of jsTests) {
  const code = run(process.execPath, [test], test);
  if (code !== 0) failures += 1;
}

if (process.env.VERIPILOT_SKIP_POWERSHELL_TESTS === "1") {
  console.log("\n== tests/framework-test.ps1 ==");
  console.log("SKIP PowerShell framework suite (VERIPILOT_SKIP_POWERSHELL_TESTS=1)");
} else {
  const shell = resolvePowerShell();
  if (!shell) {
    console.log("\n== tests/framework-test.ps1 ==");
    console.log("SKIP PowerShell framework suite (pwsh/powershell not found)");
  } else {
    const code = run(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "tests/framework-test.ps1"], "tests/framework-test.ps1");
    if (code !== 0) failures += 1;
  }
}

if (failures) {
  console.error(`\ntest runner: ${failures} suite(s) failed`);
  process.exit(1);
}

console.log("\ntest runner: PASS");
