#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const projectLock = require("../lib/lock.js");
const registry = require("../lib/registry.js");
const doctor = require("../lib/veripilot-doctor.js");
const adapter = require("../adapters/deveco-cli/bin/deveco-cli-adapter.js");
const safeArtifacts = require("../lib/safe-artifacts.js");
const autoRunIntegrity = require("../lib/auto-run-integrity.js");

const repoRoot = path.resolve(__dirname, "..");
const registryPath = path.join(repoRoot, "lib", "registry.js");
const lockCliPath = path.join(repoRoot, "lib", "lock.js");
const traceCliPath = path.join(repoRoot, "lib", "pilot-trace.js");
const workspaceReadmeCliPath = path.join(repoRoot, "lib", "workspace-readme.js");
const adapterPath = path.join(repoRoot, "adapters", "deveco-cli", "bin", "deveco-cli-adapter.js");

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function testAtomicOwnedProjectLock() {
  const project = tempDir("vp-owned-lock");
  try {
    const first = projectLock.acquireLock(project, "req-a", process.pid);
    assert.strictEqual(projectLock.inspectLock(project).status, "held");
    assert.throws(() => projectLock.acquireLock(project, "req-b", process.pid), /locked by live pid/);
    assert.throws(() => projectLock.releaseLock(project, "req-b", { token: first.owner_token }), /ownership mismatch/);
    assert.throws(() => projectLock.releaseLock(project, "req-a", { pid: process.pid }), /ownership mismatch/);
    assert.strictEqual(projectLock.inspectLock(project).status, "held");
    const released = projectLock.releaseLock(project, "req-a", { token: first.owner_token });
    assert.strictEqual(released.released, true);
    assert.strictEqual(projectLock.inspectLock(project).status, "free");
    const second = projectLock.acquireLock(project, "req-b", 2147483647);
    assert.strictEqual(projectLock.inspectLock(project).status, "held", "fresh lease must survive a transient owner process");
    projectLock.releaseLock(project, "req-b", { token: second.owner_token });
    assert.strictEqual(first.schema_version, projectLock.SCHEMA_VERSION);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

function testMalformedLockRecoversOnlyAfterGrace() {
  const project = tempDir("vp-malformed-lock");
  try {
    const file = path.join(project, ".veripilot.lock");
    fs.writeFileSync(file, "");
    assert.strictEqual(projectLock.inspectLock(project).status, "invalid");
    assert.throws(() => projectLock.acquireLock(project, "req-a", process.pid), /invalid project lock/);
    const old = new Date(Date.now() - projectLock.INVALID_LOCK_GRACE_MS - 1000);
    fs.utimesSync(file, old, old);
    assert.strictEqual(projectLock.inspectLock(project).status, "stale");
    const acquired = projectLock.acquireLock(project, "req-a", process.pid);
    assert.strictEqual(projectLock.inspectLock(project).status, "held");
    projectLock.releaseLock(project, "req-a", { token: acquired.owner_token });
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

function testExpiredLeasePreservesLiveOwnerAndRejectsUnboundedDates() {
  const project = tempDir("vp-expired-live-lock");
  try {
    const first = projectLock.acquireLock(project, "req-old", process.pid);
    const file = path.join(project, ".veripilot.lock");
    const expired = {
      ...first,
      created_at: new Date(Date.now() - 60_000).toISOString(),
      lease_expires_at: new Date(Date.now() - 1000).toISOString()
    };
    fs.writeFileSync(file, JSON.stringify(expired, null, 2));
    assert.strictEqual(projectLock.inspectLock(project).status, "held",
      "an expired recovery lease must not permit overlap with a live owner");
    assert.throws(() => projectLock.acquireLock(project, "req-new", process.pid), /locked by live pid/);
    projectLock.releaseLock(project, "req-old", { token: first.owner_token });

    const unbounded = projectLock.acquireLock(project, "req-unbounded", process.pid);
    fs.writeFileSync(file, JSON.stringify({
      ...unbounded,
      created_at: new Date().toISOString(),
      lease_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    }, null, 2));
    assert.strictEqual(projectLock.inspectLock(project).status, "invalid",
      "a far-future lease must not create an indefinitely held lock");

    fs.writeFileSync(file, JSON.stringify({
      ...unbounded,
      created_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      lease_expires_at: new Date(Date.now() + 35 * 60 * 1000).toISOString()
    }, null, 2));
    assert.strictEqual(projectLock.inspectLock(project).status, "invalid",
      "a lock created implausibly in the future must be rejected");
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

function testTakeoverGuardRecoveryIsBoundedAndPathSafe() {
  const root = tempDir("vp-takeover-guard");
  const project = path.join(root, "project");
  const outside = path.join(root, "outside.txt");
  fs.mkdirSync(project);
  fs.writeFileSync(outside, "preserve me");
  try {
    const symlinkGuard = path.join(project, `${projectLock.TAKEOVER_GUARD_PREFIX}${"a".repeat(48)}`);
    fs.symlinkSync(outside, symlinkGuard);
    let acquired = projectLock.acquireLock(project, "req-symlink", process.pid);
    projectLock.releaseLock(project, "req-symlink", { token: acquired.owner_token });
    assert.strictEqual(fs.readFileSync(outside, "utf8"), "preserve me", "guard scanning must not follow symlinks");
    fs.unlinkSync(symlinkGuard);

    const malformedGuard = path.join(project, `${projectLock.TAKEOVER_GUARD_PREFIX}${"b".repeat(48)}`);
    fs.writeFileSync(malformedGuard, "not-json");
    assert.throws(
      () => projectLock.acquireLock(project, "req-blocked", process.pid),
      /acquisition is already in progress/,
      "a fresh invalid guard gets a bounded recovery grace period"
    );
    const old = new Date(Date.now() - projectLock.INVALID_LOCK_GRACE_MS - 1000);
    fs.utimesSync(malformedGuard, old, old);
    acquired = projectLock.acquireLock(project, "req-recovered", process.pid);
    assert.strictEqual(fs.existsSync(malformedGuard), false, "expired invalid guard should be recovered");
    projectLock.releaseLock(project, "req-recovered", { token: acquired.owner_token });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function runLockContender(project, reqId, startAt) {
  const source = `
const lock = require(process.argv[1]);
const project = process.argv[2];
const reqId = process.argv[3];
const startAt = Number(process.argv[4]);
while (Date.now() < startAt) {}
try {
  const record = lock.acquireLock(project, reqId, process.pid);
  process.stdout.write(JSON.stringify({ ok: true, req_id: reqId, token: record.owner_token }));
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, req_id: reqId, error: error.message }));
}
`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", source, lockCliPath, project, reqId, String(startAt)], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0) return reject(new Error(`contender exited ${code}: ${stderr}`));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(new Error(`invalid contender output: ${stdout}\n${stderr}`)); }
    });
  });
}

async function testCompetingStaleTakeoverIsSerialized() {
  const project = tempDir("vp-competing-takeover");
  try {
    const old = projectLock.acquireLock(project, "req-old", 2147483647);
    const file = path.join(project, ".veripilot.lock");
    fs.writeFileSync(file, JSON.stringify({
      ...old,
      created_at: new Date(Date.now() - 60_000).toISOString(),
      lease_expires_at: new Date(Date.now() - 1000).toISOString()
    }, null, 2));
    const startAt = Date.now() + 250;
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => (
      runLockContender(project, `req-contender-${index}`, startAt)
    )));
    const winners = results.filter(item => item.ok);
    assert.strictEqual(winners.length, 1, JSON.stringify(results, null, 2));
    const held = projectLock.inspectLock(project);
    assert.strictEqual(held.status, "held");
    assert.strictEqual(held.lock.req_id, winners[0].req_id, "the final owner must be the sole successful contender");
    assert.strictEqual(held.lock.owner_token, winners[0].token);
    projectLock.releaseLock(project, winners[0].req_id, { token: winners[0].token });
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

function testLockCliRequiresTokenAndRedactsOwnership() {
  const project = tempDir("vp-lock-cli");
  try {
    const acquired = spawnSync(process.execPath, [lockCliPath, "acquire", project, "req-cli", "--pid", String(process.pid), "--json"], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    assert.strictEqual(acquired.status, 0, acquired.stderr);
    const token = JSON.parse(acquired.stdout).lock.owner_token;
    assert.match(token, /^[a-f0-9]{48}$/);

    const checked = spawnSync(process.execPath, [lockCliPath, "check", project, "--json"], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    assert.strictEqual(checked.status, 0, checked.stderr);
    assert.strictEqual(JSON.parse(checked.stdout).lock.owner_token, "[redacted]");
    assert.doesNotMatch(checked.stdout, new RegExp(token), "check output must not disclose the release credential");

    let rejected = spawnSync(process.execPath, [lockCliPath, "release", project, "req-cli", "--pid", String(process.pid)], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    assert.notStrictEqual(rejected.status, 0, "a matching pid must not substitute for the owner token");
    assert.match(rejected.stderr, /requires --token/);
    rejected = spawnSync(process.execPath, [lockCliPath, "release", project, "req-spoof", "--token", token], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    assert.notStrictEqual(rejected.status, 0, "the token must not authorize a different request id");
    assert.match(rejected.stderr, /ownership mismatch/);
    assert.strictEqual(projectLock.inspectLock(project).status, "held");

    const released = spawnSync(process.execPath, [lockCliPath, "release", project, "req-cli", "--token", token, "--json"], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    assert.strictEqual(released.status, 0, released.stderr);
    assert.strictEqual(JSON.parse(released.stdout).lock.owner_token, "[redacted]");
    assert.doesNotMatch(released.stdout, new RegExp(token), "release output must not echo the credential");
    assert.strictEqual(projectLock.inspectLock(project).status, "free");
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

function testRegistryUsesPilotStateAndSetWorkspace() {
  const root = tempDir("vp-registry-admin");
  const workspace = path.join(root, "VeriPilotWorkspace");
  try {
    const req = path.join(workspace, "req-1");
    write(path.join(req, "IR.md"), "# Current requirement\n");
    write(path.join(req, "state.json"), JSON.stringify({ type: "R1", phase: "S3", status: "running", updated_at: "2026-01-01T00:00:00.000Z" }));
    write(path.join(req, "pilot-state.json"), JSON.stringify({ current_loop: "qa_loop", stage: "qa_accepted", project: "/current/project", updated_at: "2026-02-01T00:00:00.000Z" }));
    write(path.join(workspace, "doctor", "artifacts", "preflight.json"), "{}");
    const rebuilt = registry.rebuild(workspace);
    assert.strictEqual(rebuilt.requirements.length, 1, "doctor artifact directory must not become a requirement");
    assert.strictEqual(rebuilt.requirements[0].phase, "qa_loop");
    assert.strictEqual(rebuilt.requirements[0].status, "qa_accepted");
    assert.strictEqual(rebuilt.requirements[0].state_source, "pilot-state.json");
    assert.strictEqual(rebuilt.requirements[0].target_project, "/current/project");
    const result = spawnSync(process.execPath, [registryPath, "set", "req-1", "ephemeral", "true", "--workspace", workspace], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const saved = JSON.parse(fs.readFileSync(path.join(workspace, "registry.json"), "utf8"));
    assert.strictEqual(saved.requirements[0].ephemeral, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testDerivedStateReadersRejectLinkedState() {
  const root = tempDir("vp-derived-state-readers");
  const workspace = path.join(root, "VeriPilotWorkspace");
  const req = path.join(workspace, "req-linked");
  const outside = path.join(root, "outside-state.json");
  fs.mkdirSync(req, { recursive: true });
  write(path.join(req, "IR.md"), "# Linked-state fixture\n");
  write(outside, JSON.stringify({ current_milestone: "M9", stage: "done" }));

  const assertRejected = () => {
    assert.throws(() => registry.rebuild(workspace), /regular|hard link|symlink/,
      "registry rebuild must not persist metadata from linked authoritative state");
    for (const [script, args] of [
      [traceCliPath, [req, "--json"]],
      [workspaceReadmeCliPath, ["update", req]]
    ]) {
      const result = spawnSync(process.execPath, [script, ...args], {
        cwd: repoRoot,
        encoding: "utf8",
        shell: false
      });
      assert.notStrictEqual(result.status, 0, `${path.basename(script)} must reject linked state`);
      assert.match(`${result.stdout || ""}${result.stderr || ""}`, /regular|hard link|symlink/);
    }
  };

  try {
    fs.linkSync(outside, path.join(req, "pilot-state.json"));
    assertRejected();
    fs.unlinkSync(path.join(req, "pilot-state.json"));
    if (process.platform !== "win32") {
      fs.symlinkSync(outside, path.join(req, "pilot-state.json"));
      assertRejected();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testAuthoritativeArtifactReadersRejectHardLinks() {
  const root = tempDir("vp-authoritative-artifact-readers");
  const req = path.join(root, "req");
  const artifacts = path.join(req, "artifacts");
  const outside = path.join(root, "outside-events.jsonl");
  fs.mkdirSync(artifacts, { recursive: true });
  write(outside, `${JSON.stringify({
    schema_version: autoRunIntegrity.EVENT_SCHEMA,
    event: "veripilot_auto_run_start",
    generated_at: new Date().toISOString(),
    veripilot_auto_run_id: "run-1"
  })}\n`);
  try {
    fs.linkSync(outside, path.join(artifacts, "veripilot-auto-events.jsonl"));
    assert.throws(
      () => safeArtifacts.readArtifactFileIfExists(req, "veripilot-auto-events.jsonl", "auto event log"),
      /hard link/,
      "authoritative artifact reads must reject a second hard-link name"
    );
    assert.strictEqual(autoRunIntegrity.readEvents(req).ok, false,
      "hard-linked auto events must never authorize an automatic action");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testDoctorRequiresVersionsAndCommands() {
  let summary = doctor.summarizeVerikit({
    exit_code: 0,
    stdout: JSON.stringify({ status: "available", tools: [{ path: "/tmp/verikit", version: null }] }),
    stderr: "",
    error: null
  });
  assert.strictEqual(summary.ok, false);
  const devecoOutput = commands => JSON.stringify({
    adapter_json: {
      status: "available",
      tools: [
        { name: "DevEco Studio", status: "available", path: "/tmp/studio" },
        { name: "devecocli", status: "available", version: "1.2.3", commands }
      ]
    }
  });
  summary = doctor.summarizeDeveco({ exit_code: 0, stdout: devecoOutput(["build"]), stderr: "", error: null });
  assert.strictEqual(summary.ok, false);
  assert.strictEqual(summary.status, "partial");
  summary = doctor.summarizeDeveco({ exit_code: 0, stdout: devecoOutput(["create", "build", "run"]), stderr: "", error: null });
  assert.strictEqual(summary.ok, true);
}

function writeBuildCli(root) {
  const cli = path.join(root, "fake-devecocli.js");
  write(cli, `
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("9.9.9"); process.exit(0); }
if (args.includes("--help")) {
  console.log("Commands:");
  for (const name of ["create", "build", "run", "device", "emulator", "log", "docs"]) console.log("  " + name);
  process.exit(0);
}
if (args[0] === "build" && process.env.FAKE_TOUCH_HAP === "1") {
  const file = path.join(process.cwd(), "entry", "build", "entry-default.hap");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(Date.now()));
}
process.exit(0);
`);
  return cli;
}

function runBuild(adapterCli, project, artifacts, env = {}) {
  return spawnSync(process.execPath, [adapterPath, "build", "--project", project, "--artifacts", artifacts], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, DEVECOCLI: adapterCli, ...env }
  });
}

function testAdapterDoesNotClaimStaleHaps() {
  const root = tempDir("vp-adapter-hap");
  try {
    const project = path.join(root, "project");
    const artifacts = path.join(root, "artifacts");
    write(path.join(project, "old", "stale.hap"), "stale");
    const cli = writeBuildCli(root);
    let result = runBuild(cli, project, artifacts);
    assert.strictEqual(result.status, 0, result.stderr);
    let output = JSON.parse(result.stdout);
    assert.strictEqual(output.status, "partial");
    assert.strictEqual(output.artifacts.some(item => item.type === "hap_artifact"), false);
    result = runBuild(cli, project, artifacts, { FAKE_TOUCH_HAP: "1" });
    assert.strictEqual(result.status, 0, result.stderr);
    output = JSON.parse(result.stdout);
    const haps = output.artifacts.filter(item => item.type === "hap_artifact");
    assert.strictEqual(output.status, "ok");
    assert.strictEqual(haps.length, 1);
    assert.match(haps[0].path, /entry-default\.hap$/);
    assert.doesNotMatch(haps[0].path, /stale\.hap$/);
    assert.match(haps[0].sha256, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testRemoteArgumentValidation() {
  assert.strictEqual(adapter.validatedInteger("42", "x"), "42");
  assert.throws(() => adapter.validatedInteger("1;reboot", "x"), /integer/);
  assert.strictEqual(adapter.validatedRemoteToken("com.example.app", "bundle"), "com.example.app");
  assert.throws(() => adapter.validatedRemoteToken("app;reboot", "bundle"), /unsupported/);
  assert.strictEqual(adapter.validatedRemoteText("hello world", "text"), "hello world");
  assert.throws(() => adapter.validatedRemoteText("hello;reboot", "text"), /metacharacters/);
}

const tests = [
  testAtomicOwnedProjectLock,
  testMalformedLockRecoversOnlyAfterGrace,
  testExpiredLeasePreservesLiveOwnerAndRejectsUnboundedDates,
  testTakeoverGuardRecoveryIsBoundedAndPathSafe,
  testCompetingStaleTakeoverIsSerialized,
  testLockCliRequiresTokenAndRedactsOwnership,
  testRegistryUsesPilotStateAndSetWorkspace,
  testDerivedStateReadersRejectLinkedState,
  testAuthoritativeArtifactReadersRejectHardLinks,
  testDoctorRequiresVersionsAndCommands,
  testAdapterDoesNotClaimStaleHaps,
  testRemoteArgumentValidation
];
(async () => {
  for (const test of tests) {
    await test();
    console.log(`PASS ${test.name}`);
  }
  console.log(`admin-lock-adapter-test: ${tests.length} PASS`);
})().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
