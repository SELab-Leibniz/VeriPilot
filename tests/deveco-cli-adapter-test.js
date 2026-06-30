#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const repoRoot = path.resolve(__dirname, "..");
const adapterPath = path.join(repoRoot, "adapters", "deveco-cli", "bin", "deveco-cli-adapter.js");

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

function writeFile(file, text = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function writeExecutable(file, text = "") {
  writeFile(file, text);
  fs.chmodSync(file, 0o755);
}

function writeFakeDevecoCli(root) {
  const cli = path.join(root, "fake-devecocli.js");
  writeFile(cli, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("9.9.9");
  process.exit(0);
}
if (args[0] === "serve" && args.includes("--help")) {
  console.log("serve mcp");
  process.exit(0);
}
if (args.includes("--help")) {
  console.log("Commands:");
  for (const name of ["build", "run", "device", "emulator", "log", "create", "docs"]) {
    console.log("  " + name);
  }
  process.exit(0);
}
process.exit(0);
`);
  return cli;
}

function makeMacStudioFixture(root) {
  const app = path.join(root, "DevEco-Studio.app");
  const contents = path.join(app, "Contents");
  const sdk = path.join(contents, "sdk");
  writeFile(path.join(sdk, "default", "openharmony", "toolchains", "hdc"));
  writeFile(path.join(contents, "tools", "emulator", "Emulator"));
  return { app, contents, sdk };
}

function writeFailingEmulatorListDevecoCli(root) {
  const fakeCli = path.join(root, "fake-devecocli.js");
  writeFile(fakeCli, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("9.9.9");
  process.exit(0);
}
if (args[0] === "serve" && args.includes("--help")) {
  console.log("serve mcp");
  process.exit(0);
}
if (args.includes("--help")) {
  console.log("Commands:");
  for (const name of ["build", "run", "device", "emulator", "log", "create", "docs"]) {
    console.log("  " + name);
  }
  process.exit(0);
}
if (args[0] === "emulator" && args[1] === "list") {
  console.error("Failed to determine DevEco Studio version from Contents/Info.plist");
  process.exit(1);
}
process.exit(0);
`);
  return fakeCli;
}

function writeFallbackEmulatorTools(fixture) {
  writeExecutable(path.join(fixture.sdk, "default", "openharmony", "toolchains", "hdc"), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "list" && args[1] === "targets") {
  console.log("[Empty]");
  process.exit(0);
}
process.exit(0);
`);
  writeExecutable(path.join(fixture.contents, "tools", "emulator", "Emulator"), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "-list" && args[1] === "-details") {
  console.log(JSON.stringify([{ name: "Pura 90", isRunning: "false", deviceType: "phone", "os.osVersion": "HarmonyOS 6.1.1(24)" }], null, 2));
  process.exit(0);
}
process.exit(1);
`);
}

function runNodeScript(script, env = {}) {
  return spawnSync(process.execPath, ["-e", script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...env }
  });
}

function parseJsonOutput(result) {
  assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return JSON.parse(String(result.stdout || "").trim());
}

function testAdapterCanBeRequiredWithoutRunningCli() {
  const result = runNodeScript(`
const adapter = require(${JSON.stringify(adapterPath)});
if (typeof adapter.detect !== "function") throw new Error("detect export missing");
if (typeof adapter.resolveStudioHome !== "function") throw new Error("resolveStudioHome export missing");
if (typeof adapter.defaultStudioHomes !== "function") throw new Error("defaultStudioHomes export missing");
console.log(JSON.stringify({ ok: true }));
`);
  const out = parseJsonOutput(result);
  assert.strictEqual(out.ok, true);
}

function testMacAppRootEnvNormalizesToContentsAndFindsTools() {
  const root = tempDir("vp-deveco-mac-app");
  const fakeCli = writeFakeDevecoCli(root);
  const fixture = makeMacStudioFixture(root);
  const result = runNodeScript(`
const adapter = require(${JSON.stringify(adapterPath)});
const d = adapter.detect({
  platform: "darwin",
  env: {
    DEVECOCLI: ${JSON.stringify(fakeCli)},
    DEVECO_STUDIO_HOME: ${JSON.stringify(fixture.app)},
    PATH: ""
  }
});
console.log(JSON.stringify({
  studioHome: d.studioHome,
  sdk: d.sdk,
  hdc: d.hdc,
  emulator: d.emulator,
  tools: d.tools.map(t => t.name)
}));
`);
  const out = parseJsonOutput(result);
  assert.strictEqual(out.studioHome, fixture.contents);
  assert.strictEqual(out.sdk, fixture.sdk);
  assert.strictEqual(out.hdc, path.join(fixture.sdk, "default", "openharmony", "toolchains", "hdc"));
  assert.strictEqual(out.emulator, path.join(fixture.contents, "tools", "emulator", "Emulator"));
  assert.deepStrictEqual(out.tools.filter(name => ["DevEco Studio", "HarmonyOS SDK", "hdc", "Emulator"].includes(name)), [
    "DevEco Studio",
    "HarmonyOS SDK",
    "hdc",
    "Emulator"
  ]);
}

function testMacStudioSearchPathsDiscoverFixtureWithoutProjectCoupling() {
  const root = tempDir("vp-deveco-search");
  const fakeCli = writeFakeDevecoCli(root);
  const fixture = makeMacStudioFixture(root);
  const unrelatedProject = path.join(root, "unrelated-project");
  fs.mkdirSync(unrelatedProject);
  const result = runNodeScript(`
const adapter = require(${JSON.stringify(adapterPath)});
const d = adapter.detect({
  platform: "darwin",
  env: {
    DEVECOCLI: ${JSON.stringify(fakeCli)},
    VERIPILOT_DEVECO_STUDIO_PATHS: ${JSON.stringify(fixture.app)},
    CLAUDE_PROJECT_DIR: ${JSON.stringify(unrelatedProject)},
    PATH: ""
  }
});
console.log(JSON.stringify({ studioHome: d.studioHome, sdk: d.sdk, hdc: d.hdc }));
`);
  const out = parseJsonOutput(result);
  assert.strictEqual(out.studioHome, fixture.contents);
  assert.strictEqual(out.sdk, fixture.sdk);
  assert.strictEqual(out.hdc, path.join(fixture.sdk, "default", "openharmony", "toolchains", "hdc"));
}

function testPlatformDefaultStudioCandidatesKeepWindowsAndAddMac() {
  const result = runNodeScript(`
const adapter = require(${JSON.stringify(adapterPath)});
console.log(JSON.stringify({
  win32: adapter.defaultStudioHomes({ platform: "win32", env: {} }),
  darwin: adapter.defaultStudioHomes({ platform: "darwin", env: { HOME: "/Users/example" } }),
  linux: adapter.defaultStudioHomes({ platform: "linux", env: { HOME: "/home/example" } })
}));
`);
  const out = parseJsonOutput(result);
  assert(out.win32.includes("C:/Program Files/Huawei/DevEco Studio"));
  assert(out.darwin.includes("/Applications/DevEco-Studio.app"));
  assert(out.darwin.includes("/Applications/DevEco Studio.app"));
  assert(out.darwin.includes("/Users/example/Applications/DevEco-Studio.app"));
  assert(out.linux.includes("/opt/Huawei/DevEco Studio"));
}

function testPreflightFallsBackToEmulatorToolWhenDevecoCliEmulatorListFails() {
  const root = tempDir("vp-deveco-emulator-fallback");
  const artifacts = path.join(root, "artifacts");
  const fixture = makeMacStudioFixture(root);
  const fakeCli = writeFailingEmulatorListDevecoCli(root);
  writeFallbackEmulatorTools(fixture);
  const result = spawnSync(process.execPath, [
    adapterPath,
    "preflight",
    "--project",
    repoRoot,
    "--artifacts",
    artifacts
  ], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      DEVECOCLI: fakeCli,
      DEVECO_STUDIO_HOME: fixture.app,
      PATH: ""
    }
  });
  const out = parseJsonOutput(result);
  assert.strictEqual(out.status, "ok");
  assert.strictEqual(out.preflight.emulators.status, "available");
  assert.strictEqual(out.preflight.emulators.source, "emulator_tool");
  assert(out.preflight.emulators.instances.some(line => line.includes("Pura 90")));
  assert(out.preflight.emulators.devecocli_error.includes("Failed to determine DevEco Studio version"));
  assert(out.warnings.some(warning => warning.includes("Emulator binary fallback")));
}

function testEmulatorListFallsBackToEmulatorToolWhenDevecoCliEmulatorListFails() {
  const root = tempDir("vp-deveco-emulator-list-fallback");
  const fixture = makeMacStudioFixture(root);
  const fakeCli = writeFailingEmulatorListDevecoCli(root);
  writeFallbackEmulatorTools(fixture);
  const result = spawnSync(process.execPath, [
    adapterPath,
    "emulator-list"
  ], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      DEVECOCLI: fakeCli,
      DEVECO_STUDIO_HOME: fixture.app,
      PATH: ""
    }
  });
  const out = parseJsonOutput(result);
  assert.strictEqual(out.status, "ok");
  assert.deepStrictEqual(out.emulators, ["Pura 90  stopped  phone  HarmonyOS 6.1.1(24)"]);
  assert.strictEqual(out.emulator_probe.source, "emulator_tool");
  assert(out.emulator_probe.devecocli_error.includes("Failed to determine DevEco Studio version"));
  assert(out.warnings.some(warning => warning.includes("Emulator binary fallback")));
}

const tests = [
  testAdapterCanBeRequiredWithoutRunningCli,
  testMacAppRootEnvNormalizesToContentsAndFindsTools,
  testMacStudioSearchPathsDiscoverFixtureWithoutProjectCoupling,
  testPlatformDefaultStudioCandidatesKeepWindowsAndAddMac,
  testPreflightFallsBackToEmulatorToolWhenDevecoCliEmulatorListFails,
  testEmulatorListFallsBackToEmulatorToolWhenDevecoCliEmulatorListFails
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`deveco-cli-adapter-test: ${tests.length} PASS`);
