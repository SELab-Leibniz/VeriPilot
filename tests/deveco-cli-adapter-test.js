#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const repoRoot = path.resolve(__dirname, "..");
const adapterPath = path.join(repoRoot, "adapters", "deveco-cli", "bin", "deveco-cli-adapter.js");
const adapter = require(adapterPath);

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

function hardLinksAvailable(root) {
  const source = path.join(root, "hardlink-probe-source");
  const linked = path.join(root, "hardlink-probe-linked");
  fs.writeFileSync(source, "probe");
  try {
    fs.linkSync(source, linked);
    fs.unlinkSync(linked);
    fs.unlinkSync(source);
    return true;
  } catch (error) {
    try { fs.unlinkSync(linked); } catch {}
    try { fs.unlinkSync(source); } catch {}
    if (["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error && error.code)) {
      console.log(`SKIP hard-link regression: ${error.code}`);
      return false;
    }
    throw error;
  }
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

function writeFakeHdcSdk(root) {
  const sdk = path.join(root, "sdk");
  const hdc = path.join(sdk, "default", "openharmony", "toolchains", "hdc");
  writeExecutable(hdc, `#!${process.execPath}
const fs = require("fs");
const path = require("path");
let args = process.argv.slice(2);
if (process.env.FAKE_HDC_MARKER) fs.writeFileSync(process.env.FAKE_HDC_MARKER, "invoked");
if (args[0] === "-t") args = args.slice(2);
if (args[0] === "list" && args[1] === "targets") {
  console.log("fake-device");
  process.exit(0);
}
if (args[0] === "shell" && args.includes("snapshot_display")) {
  const remote = args[args.length - 1];
  if (!/veripilot-\\d+-[a-f0-9]{24}\\.jpeg$/.test(remote)) process.exit(31);
  process.exit(0);
}
if (args[0] === "shell" && args.includes("dumpLayout")) {
  const remote = args[args.length - 1];
  if (!/veripilot-ui-\\d+-[a-f0-9]{24}\\.json$/.test(remote)) process.exit(32);
  process.exit(0);
}
if (args[0] === "shell" && args.includes("uiInput")) process.exit(0);
if (args[0] === "file" && args[1] === "recv") {
  const remote = args[2];
  const local = args[3];
  const named = fs.lstatSync(local);
  if (!named.isFile() || named.isSymbolicLink() || named.size !== 0 || named.nlink !== 1) process.exit(41);
  if (!/^(?:screenshot|ui-layout)-\\d+-[a-f0-9]{24}\\.(?:jpeg|json)$/.test(path.basename(local))) process.exit(42);
  if (process.env.FAKE_RECV_RACE === "hardlink") {
    fs.unlinkSync(local);
    fs.linkSync(process.env.FAKE_RECV_SENTINEL, local);
    process.exit(0);
  }
  if (process.env.FAKE_RECV_RACE === "symlink") {
    fs.unlinkSync(local);
    fs.symlinkSync(process.env.FAKE_RECV_SENTINEL, local);
    process.exit(0);
  }
  if (process.env.FAKE_RECV_SIZE) {
    fs.truncateSync(local, Number(process.env.FAKE_RECV_SIZE));
    process.exit(0);
  }
  if (/\\.json$/.test(remote)) {
    fs.writeFileSync(local, JSON.stringify({ attributes: { text: "Tap Me", bounds: "[10,20][110,120]", id: "tap-button" } }));
  } else {
    fs.writeFileSync(local, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  }
  process.exit(0);
}
process.exit(1);
`);
  return { sdk, hdc };
}

function runAdapter(command, artifacts, sdk, env = {}) {
  return spawnSync(process.execPath, [adapterPath, command, "--artifacts", artifacts], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      HARMONY_SDK_HOME: sdk,
      DEVECO_SDK_HOME: sdk,
      DEVECOCLI: path.join(path.dirname(sdk), "missing-devecocli"),
      DEVECO_STUDIO_HOME: path.join(path.dirname(sdk), "missing-studio"),
      PATH: "",
      ...env
    }
  });
}

function parseAdapterOutput(result) {
  return JSON.parse(String(result.stdout || "").trim());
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
    HOME: ${JSON.stringify(root)},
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
    HOME: ${JSON.stringify(root)},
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

function testPreflightToolchainPreservesPartialCliStatus() {
  const status = adapter.toolchainStatus({
    devecocli: "/tmp/devecocli",
    tools: [{ name: "devecocli", path: "/tmp/devecocli", status: "partial", commands: ["build"] }],
    devecoSurface: { commands: ["build"] }
  });
  assert.strictEqual(status.devecocli.status, "partial");
  assert.strictEqual(status.devecocli.version, null);
}

function testDoctorAdvertisesOnlyIndependentlyUsableCliCommands() {
  const root = tempDir("vp-deveco-partial-doctor");
  try {
    const cli = path.join(root, "partial-devecocli.js");
    writeFile(cli, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("9.9.9"); process.exit(0); }
if (args.includes("--help")) { console.log("Commands:\\n  build"); process.exit(0); }
process.exit(0);
`);
    const result = spawnSync(process.execPath, [adapterPath, "doctor"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, DEVECOCLI: cli, DEVECO_STUDIO_HOME: path.join(root, "missing-studio"), PATH: "" }
    });
    const out = parseJsonOutput(result);
    assert.strictEqual(out.status, "partial");
    assert(out.capabilities.includes("build"));
    assert(out.capabilities.includes("clean"));
    assert(!out.capabilities.includes("create"));
    assert(!out.capabilities.includes("run"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testWriteLogRejectsSymlinkDestinations() {
  if (process.platform === "win32") return;
  const root = tempDir("vp-deveco-log-symlink");
  try {
    const artifacts = path.join(root, "artifacts");
    const outside = path.join(root, "outside.log");
    fs.mkdirSync(artifacts);
    fs.writeFileSync(outside, "preserve me");
    fs.symlinkSync(outside, path.join(artifacts, "build.log"));
    assert.throws(() => adapter.writeLog(artifacts, "build.log", "overwrite"), /symlink/i);
    assert.strictEqual(fs.readFileSync(outside, "utf8"), "preserve me");

    const linkedArtifacts = path.join(root, "linked-artifacts");
    fs.symlinkSync(artifacts, linkedArtifacts, "dir");
    assert.throws(() => adapter.writeLog(linkedArtifacts, "other.log", "outside"), /regular.*directory/i);
    assert.strictEqual(fs.existsSync(path.join(artifacts, "other.log")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testWriteLogRejectsHardLinkDestinations() {
  const root = tempDir("vp-deveco-log-hardlink");
  try {
    if (!hardLinksAvailable(root)) return;
    const artifacts = path.join(root, "artifacts");
    const sentinel = path.join(root, "sentinel.log");
    fs.mkdirSync(artifacts);
    fs.writeFileSync(sentinel, "preserve me");
    fs.linkSync(sentinel, path.join(artifacts, "run.log"));
    assert.throws(() => adapter.writeLog(artifacts, "run.log", "overwrite"), /hard link/i);
    assert.strictEqual(fs.readFileSync(sentinel, "utf8"), "preserve me");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testHdcReceivesUseReservedRandomSingleLinkTargets() {
  const root = tempDir("vp-deveco-hdc-reserved");
  try {
    const { sdk } = writeFakeHdcSdk(root);
    const artifacts = path.join(root, "artifacts");
    const seen = new Set();
    for (const [command, extraEnv, expectedType, prefix, extension] of [
      ["screenshot", {}, "app_screenshot", "screenshot", "jpeg"],
      ["dump-layout", { VERIPILOT_UI_EXPECT: "Tap Me" }, "verify_output", "ui-layout", "json"],
      ["click-by-layout", { VERIPILOT_UI_TEXT: "Tap Me" }, "verify_output", "ui-layout", "json"]
    ]) {
      const result = runAdapter(command, artifacts, sdk, extraEnv);
      assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
      const out = parseAdapterOutput(result);
      assert.strictEqual(out.status, "ok");
      const artifact = out.artifacts.find(item => item.type === expectedType && new RegExp(`^${prefix}-`).test(path.basename(item.path)));
      assert(artifact, `${command} did not return its received artifact: ${JSON.stringify(out.artifacts)}`);
      const name = path.basename(artifact.path);
      assert.match(name, new RegExp(`^${prefix}-\\d+-[a-f0-9]{24}\\.${extension}$`));
      assert(!seen.has(name), `receive target was reused: ${name}`);
      seen.add(name);
      const stat = fs.lstatSync(artifact.path);
      assert(stat.isFile() && !stat.isSymbolicLink());
      assert.strictEqual(stat.nlink, 1);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testHdcCommandsRejectSymlinkArtifactDirectoriesBeforeInvocation() {
  if (process.platform === "win32") return;
  const root = tempDir("vp-deveco-hdc-artifacts-symlink");
  try {
    const { sdk } = writeFakeHdcSdk(root);
    const outside = path.join(root, "outside");
    const linkedArtifacts = path.join(root, "linked-artifacts");
    const marker = path.join(root, "hdc-invoked");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, linkedArtifacts, "dir");
    const result = runAdapter("screenshot", linkedArtifacts, sdk, { FAKE_HDC_MARKER: marker });
    assert.notStrictEqual(result.status, 0);
    assert.match(parseAdapterOutput(result).errors.join("\n"), /artifacts directory.*symlink/i);
    assert.strictEqual(fs.existsSync(marker), false, "HDC must not run before the artifacts directory is validated");
    assert.deepStrictEqual(fs.readdirSync(outside), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testHdcReceiveRejectsHardLinkAndSymlinkRaces() {
  const root = tempDir("vp-deveco-hdc-receive-race");
  try {
    const { sdk } = writeFakeHdcSdk(root);
    const sentinel = path.join(root, "sentinel.jpeg");
    fs.writeFileSync(sentinel, "preserve me");
    const races = [];
    if (hardLinksAvailable(root)) races.push("hardlink");
    if (process.platform !== "win32") races.push("symlink");
    for (const race of races) {
      const artifacts = path.join(root, `artifacts-${race}`);
      const result = runAdapter("screenshot", artifacts, sdk, {
        FAKE_RECV_RACE: race,
        FAKE_RECV_SENTINEL: sentinel
      });
      assert.notStrictEqual(result.status, 0, `${race} receive race should fail`);
      const out = parseAdapterOutput(result);
      assert.strictEqual(out.status, "failed");
      assert(out.artifacts.every(item => item.type !== "app_screenshot"));
      assert.strictEqual(fs.readFileSync(sentinel, "utf8"), "preserve me");
      assert.match(fs.readFileSync(path.join(artifacts, "screenshot.log"), "utf8"), /unsafe HDC receive destination|exit_code=1/i);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testHdcReceiveRejectsOversizedArtifactsBeforeClaimingOrReading() {
  const root = tempDir("vp-deveco-hdc-receive-size");
  try {
    const { sdk } = writeFakeHdcSdk(root);
    for (const [command, size, forbiddenName, extraEnv] of [
      ["screenshot", 64 * 1024 * 1024 + 1, /^screenshot-/, {}],
      ["dump-layout", 16 * 1024 * 1024 + 1, /^ui-layout-/, { VERIPILOT_UI_EXPECT: "Tap Me" }]
    ]) {
      const artifacts = path.join(root, `artifacts-${command}`);
      const result = runAdapter(command, artifacts, sdk, { ...extraEnv, FAKE_RECV_SIZE: String(size) });
      assert.notStrictEqual(result.status, 0, `${command} oversized receive should fail`);
      const out = parseAdapterOutput(result);
      assert.strictEqual(out.status, "failed");
      assert(out.artifacts.every(item => !forbiddenName.test(path.basename(item.path))), JSON.stringify(out.artifacts));
      const log = fs.readFileSync(path.join(artifacts, `${command}.log`), "utf8");
      assert.match(log, /exceeds .* bytes|exit_code=1/i);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testWindowsBatchArgumentsRejectCmdExpansion() {
  assert.strictEqual(adapter.quoteWindowsShellArg("C:\\Program Files\\DevEco\\devecocli.cmd"), '"C:\\Program Files\\DevEco\\devecocli.cmd"');
  for (const unsafe of ["%PATH%", "!DELAYED!", "x&whoami", "x|whoami", "x^y", "x\"y", "x\ny"]) {
    assert.throws(() => adapter.quoteWindowsShellArg(unsafe), /cmd\.exe/);
  }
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
      HOME: root,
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
      HOME: root,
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
  testPreflightToolchainPreservesPartialCliStatus,
  testDoctorAdvertisesOnlyIndependentlyUsableCliCommands,
  testWriteLogRejectsSymlinkDestinations,
  testWriteLogRejectsHardLinkDestinations,
  testHdcReceivesUseReservedRandomSingleLinkTargets,
  testHdcCommandsRejectSymlinkArtifactDirectoriesBeforeInvocation,
  testHdcReceiveRejectsHardLinkAndSymlinkRaces,
  testHdcReceiveRejectsOversizedArtifactsBeforeClaimingOrReading,
  testWindowsBatchArgumentsRejectCmdExpansion,
  testPreflightFallsBackToEmulatorToolWhenDevecoCliEmulatorListFails,
  testEmulatorListFallsBackToEmulatorToolWhenDevecoCliEmulatorListFails,
  testDefaultCliHomesFindUserLocalCommandLineTools,
  testAaStopTerminatesWithPidEvidence,
  testAaStopFailureAndMissingBundle,
  testBuildFallsBackToHvigorwWhenDevecoCliMissing,
  testBuildBlockedWithoutDevecoCliOrHvigorw,
  testInstallExactHapWithHashEvidence,
  testInstallTextualFailureAndBadPaths
];

function writeFakeHdcSdkWithInstall(root) {
  const sdk = path.join(root, "sdk");
  const hdc = path.join(sdk, "default", "openharmony", "toolchains", "hdc");
  writeExecutable(hdc, `#!${process.execPath}
let args = process.argv.slice(2);
if (args[0] === "-t") args = args.slice(2);
if (args[0] === "install" && args[1] === "-r") {
  if (process.env.FAKE_INSTALL_FAILS) {
    console.log("[Fail]AppMod finish");
    process.exit(0);
  }
  console.log("install bundle successfully.");
  process.exit(0);
}
process.exit(1);
`);
  return { sdk, hdc };
}

function testInstallExactHapWithHashEvidence() {
  const root = tempDir("vp-deveco-install");
  const artifacts = path.join(root, "artifacts");
  const { sdk } = writeFakeHdcSdkWithInstall(root);
  const hap = path.join(root, "entry-default-signed.hap");
  fs.writeFileSync(hap, "HAPDATA");
  const crypto = require("crypto");
  const expected = crypto.createHash("sha256").update(fs.readFileSync(hap)).digest("hex");
  const result = runAdapter("install", artifacts, sdk, { VERIPILOT_HAP_PATH: hap });
  const out = parseAdapterOutput(result);
  assert.strictEqual(result.status, 0, JSON.stringify(out));
  assert.strictEqual(out.status, "ok");
  assert.strictEqual(out.installed_hap.path, hap);
  assert.strictEqual(out.installed_hap.sha256, expected);
  const log = fs.readFileSync(path.join(artifacts, "install.log"), "utf8");
  assert.ok(/hdc install -r /.test(log), "log records the install command");
}

function testInstallTextualFailureAndBadPaths() {
  const root = tempDir("vp-deveco-install-fail");
  const { sdk } = writeFakeHdcSdkWithInstall(root);
  const hap = path.join(root, "entry.hap");
  fs.writeFileSync(hap, "HAPDATA");
  const textual = runAdapter("install", path.join(root, "a1"), sdk, {
    VERIPILOT_HAP_PATH: hap, FAKE_INSTALL_FAILS: "1"
  });
  assert.strictEqual(textual.status, 1, "exit-0 [Fail] output must be a failure");
  assert.strictEqual(parseAdapterOutput(textual).status, "failed");

  const missing = runAdapter("install", path.join(root, "a2"), sdk, {
    VERIPILOT_HAP_PATH: path.join(root, "nope.hap")
  });
  assert.strictEqual(missing.status, 2);
  assert.strictEqual(parseAdapterOutput(missing).status, "blocked");

  const notHap = runAdapter("install", path.join(root, "a3"), sdk, {
    VERIPILOT_HAP_PATH: __filename
  });
  assert.strictEqual(notHap.status, 2);

  const noEnv = runAdapter("install", path.join(root, "a4"), sdk, {});
  assert.strictEqual(noEnv.status, 2);
  assert.ok(parseAdapterOutput(noEnv).errors.some(e => /VERIPILOT_HAP_PATH/.test(e)));
}

function makeCliHomeWithHvigorw(root) {
  const cliHome = path.join(root, "Documents", "command-line-tools");
  writeFile(path.join(cliHome, "version.txt"), "Command Line Tools 6.1.1\n");
  writeExecutable(path.join(cliHome, "bin", "hvigorw"), `#!${process.execPath}
const fs = require("fs");
const path = require("path");
if (!process.env.DEVECO_SDK_HOME) { console.error("DEVECO_SDK_HOME missing"); process.exit(9); }
if (!process.env.JAVA_HOME) { console.error("JAVA_HOME missing"); process.exit(8); }
const out = path.join(process.cwd(), "entry", "build", "default", "outputs", "default");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "entry-default-unsigned.hap"), "HAP" + Date.now());
console.log("BUILD SUCCESSFUL in fake hvigorw");
process.exit(0);
`);
  writeExecutable(path.join(cliHome, "bin", "ohpm"), `#!${process.execPath}
console.log("fake ohpm install ok");
process.exit(0);
`);
  return cliHome;
}

function testBuildFallsBackToHvigorwWhenDevecoCliMissing() {
  const root = tempDir("vp-deveco-hvigorw");
  const artifacts = path.join(root, "artifacts");
  const { sdk } = writeFakeHdcSdk(root);
  makeCliHomeWithHvigorw(root);
  const studio = makeMacStudioFixture(root);
  writeFile(path.join(studio.contents, "jbr", "Contents", "Home", "bin", "java"));
  const project = path.join(root, "todo-project");
  fs.mkdirSync(project, { recursive: true });
  writeFile(path.join(project, "oh-package.json5"), "{}");
  const result = spawnSync(process.execPath, [adapterPath, "build", "--project", project, "--artifacts", artifacts], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: root,
      JAVA_HOME: "",
      HARMONY_SDK_HOME: sdk,
      DEVECO_SDK_HOME: sdk,
      DEVECOCLI: path.join(root, "missing-devecocli"),
      DEVECO_STUDIO_HOME: studio.app,
      PATH: ""
    }
  });
  const out = parseAdapterOutput(result);
  assert.strictEqual(result.status, 0, JSON.stringify(out));
  assert.strictEqual(out.status, "ok");
  assert.ok(out.artifacts.some(a => a.type === "hap_artifact"), "fallback build must claim the fresh HAP");
  const log = fs.readFileSync(out.artifacts.find(a => a.type === "build_log").path, "utf8");
  assert.ok(/hvigorw/.test(log), "build log must record the hvigorw invocation");
  assert.ok(/ohpm install/.test(log), "build log must record dependency install for missing oh_modules");
}

function testBuildBlockedWithoutDevecoCliOrHvigorw() {
  const root = tempDir("vp-deveco-noBuild");
  const artifacts = path.join(root, "artifacts");
  const { sdk } = writeFakeHdcSdk(root);
  const project = path.join(root, "todo-project");
  fs.mkdirSync(project, { recursive: true });
  const result = spawnSync(process.execPath, [adapterPath, "build", "--project", project, "--artifacts", artifacts], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: root,
      HARMONY_SDK_HOME: sdk,
      DEVECO_SDK_HOME: sdk,
      DEVECOCLI: path.join(root, "missing-devecocli"),
      DEVECO_STUDIO_HOME: path.join(root, "missing-studio"),
      PATH: ""
    }
  });
  assert.strictEqual(result.status, 2);
  const out = parseAdapterOutput(result);
  assert.strictEqual(out.status, "blocked");
  assert.ok(out.errors.some(e => /devecocli|hvigorw/.test(e)), JSON.stringify(out.errors));
}

function writeFakeHdcSdkWithProcessControl(root) {
  const sdk = path.join(root, "sdk");
  const hdc = path.join(sdk, "default", "openharmony", "toolchains", "hdc");
  writeExecutable(hdc, `#!${process.execPath}
const fs = require("fs");
let args = process.argv.slice(2);
if (args[0] === "-t") args = args.slice(2);
if (args[0] === "shell" && args[1] === "pidof") {
  const counterFile = process.env.FAKE_PID_COUNTER;
  const calls = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, "utf8")) : 0;
  fs.writeFileSync(counterFile, String(calls + 1));
  if (calls === 0) console.log("1234");
  process.exit(0);
}
if (args[0] === "shell" && args[1] === "aa" && args[2] === "force-stop") {
  process.exit(process.env.FAKE_FORCE_STOP_FAILS ? 1 : 0);
}
process.exit(1);
`);
  return { sdk, hdc };
}

function testAaStopTerminatesWithPidEvidence() {
  const root = tempDir("vp-deveco-aa-stop");
  const artifacts = path.join(root, "artifacts");
  const { sdk } = writeFakeHdcSdkWithProcessControl(root);
  const counter = path.join(root, "pid-counter");
  const result = runAdapter("aa-stop", artifacts, sdk, {
    VERIPILOT_BUNDLE_NAME: "com.example.todolist",
    FAKE_PID_COUNTER: counter
  });
  const out = parseAdapterOutput(result);
  assert.strictEqual(result.status, 0, JSON.stringify(out));
  assert.strictEqual(out.status, "ok");
  assert.strictEqual(out.process.pid_before, "1234");
  assert.strictEqual(out.process.pid_after, null);
  const log = fs.readFileSync(path.join(artifacts, "aa-stop.log"), "utf8");
  assert.ok(/pidof com\.example\.todolist \(before\)/.test(log), "log records before pid probe");
  assert.ok(/aa force-stop com\.example\.todolist/.test(log), "log records force-stop");
  assert.ok(/pidof com\.example\.todolist \(after\)/.test(log), "log records after pid probe");
}

function testAaStopFailureAndMissingBundle() {
  const root = tempDir("vp-deveco-aa-stop-fail");
  const artifacts = path.join(root, "artifacts");
  const { sdk } = writeFakeHdcSdkWithProcessControl(root);
  const counter = path.join(root, "pid-counter");
  const failed = runAdapter("aa-stop", artifacts, sdk, {
    VERIPILOT_BUNDLE_NAME: "com.example.todolist",
    FAKE_PID_COUNTER: counter,
    FAKE_FORCE_STOP_FAILS: "1"
  });
  assert.strictEqual(failed.status, 1);
  const failedOut = parseAdapterOutput(failed);
  assert.ok(failedOut.errors.some(e => /force-stop failed/.test(e)), JSON.stringify(failedOut.errors));

  const blocked = runAdapter("aa-stop", path.join(root, "artifacts2"), sdk, {});
  assert.strictEqual(blocked.status, 2);
  const blockedOut = parseAdapterOutput(blocked);
  assert.strictEqual(blockedOut.status, "blocked");
  assert.ok(blockedOut.errors.some(e => /VERIPILOT_BUNDLE_NAME/.test(e)));
}

function testDefaultCliHomesFindUserLocalCommandLineTools() {
  const root = tempDir("vp-deveco-clihome");
  const cliHome = path.join(root, "Documents", "command-line-tools");
  writeFile(path.join(cliHome, "version.txt"), "Command Line Tools 5.0\n");
  const result = runNodeScript(`
const adapter = require(${JSON.stringify(adapterPath)});
const options = { platform: "darwin", env: {
  HOME: ${JSON.stringify(root)},
  HARMONY_CLI_HOME: "",
  HARMONY_COMMAND_LINE_TOOLS: "",
  DEVECO_COMMAND_LINE_TOOLS: "",
  VERIPILOT_DEVECO_CLI_HOME_PATHS: ""
} };
console.log(JSON.stringify({
  defaults: adapter.defaultCliHomes(options),
  resolved: adapter.resolveCliHome(options)
}));
`);
  const out = parseJsonOutput(result);
  assert.ok(out.defaults.includes(cliHome), `darwin defaults must include user-local tools: ${JSON.stringify(out.defaults)}`);
  assert.strictEqual(out.resolved, cliHome);
}

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`deveco-cli-adapter-test: ${tests.length} PASS`);
