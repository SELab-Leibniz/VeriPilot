#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const verikit = require("../lib/verikit-command.js");
const safeArtifacts = require("../lib/safe-artifacts.js");
const pilotMetrics = require("../lib/pilot-metrics.js");
const irIntegrity = require("../lib/ir-integrity.js");
const granularityIntegrity = require("../lib/granularity-integrity.js");
const repoRoot = path.resolve(__dirname, "..");
const tempRoots = [];

function tempDir(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  tempRoots.push(dir);
  return dir;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function run(script, args) {
  return spawnSync(process.execPath, [path.join(repoRoot, "lib", script), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    shell: false
  });
}

function output(result) {
  return `${result.stdout || ""}\n${result.stderr || ""}`;
}

function createHardLinkOrSkip(source, destination) {
  try {
    fs.linkSync(source, destination);
    return true;
  } catch (error) {
    if (["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error && error.code)) {
      console.log(`SKIP hard-link regression: ${error.code}`);
      return false;
    }
    throw error;
  }
}

function testAtomicRootWritesIgnoreFixedTempSymlinksAndRejectDestinationSymlinks() {
  if (process.platform === "win32") return;
  const reqDir = tempDir("vp-atomic-root-write");
  const sentinel = path.join(tempDir("vp-atomic-sentinel"), "sentinel.txt");
  write(sentinel, "preserve-me\n");
  fs.symlinkSync(sentinel, path.join(reqDir, "state.json.tmp"));
  safeArtifacts.writeRequestRootAtomic(reqDir, "state.json", '{"ok":true}\n');
  assert.strictEqual(fs.readFileSync(sentinel, "utf8"), "preserve-me\n");
  assert.strictEqual(fs.readFileSync(path.join(reqDir, "state.json"), "utf8"), '{"ok":true}\n');

  const initialSnapshot = safeArtifacts.readRequestRootFileIfExists(reqDir, "state.json", "authoritative workflow state");
  safeArtifacts.writeRequestRootAtomic(reqDir, "state.json", '{"concurrent":true}\n');
  assert.throws(
    () => safeArtifacts.writeRequestRootAtomicIfUnchanged(
      reqDir,
      "state.json",
      '{"stale":true}\n',
      initialSnapshot,
      "authoritative workflow state"
    ),
    /changed after it was read|concurrent state/i
  );
  assert.strictEqual(fs.readFileSync(path.join(reqDir, "state.json"), "utf8"), '{"concurrent":true}\n',
    "compare-and-swap must preserve a concurrent authoritative-state update");
  const currentSnapshot = safeArtifacts.readRequestRootFileIfExists(reqDir, "state.json", "authoritative workflow state");
  safeArtifacts.writeRequestRootAtomicIfUnchanged(
    reqDir,
    "state.json",
    '{"cas":true}\n',
    currentSnapshot,
    "authoritative workflow state"
  );
  assert.strictEqual(fs.readFileSync(path.join(reqDir, "state.json"), "utf8"), '{"cas":true}\n');

  const stateFile = path.join(reqDir, "state.json");
  const canonicalStateFile = fs.realpathSync(stateFile);
  const renameWindowSnapshot = safeArtifacts.readRequestRootFileIfExists(reqDir, "state.json", "authoritative workflow state");
  const originalRenameSync = fs.renameSync;
  let renameWindowCompetitor = null;
  let injectedAtRename = false;
  try {
    fs.renameSync = function patchedRenameSync(source, destination) {
      if (!injectedAtRename && destination === canonicalStateFile) {
        injectedAtRename = true;
        renameWindowCompetitor = spawnSync(process.execPath, [
          "-e",
          "const safe=require(process.argv[1]);safe.writeFileAtomic(process.argv[2], process.argv[3]);",
          path.join(repoRoot, "lib", "safe-artifacts.js"),
          stateFile,
          '{"competitor":true}\n'
        ], { cwd: repoRoot, encoding: "utf8", shell: false });
      }
      return originalRenameSync.call(fs, source, destination);
    };
    safeArtifacts.writeRequestRootAtomicIfUnchanged(
      reqDir,
      "state.json",
      '{"locked-cas":true}\n',
      renameWindowSnapshot,
      "authoritative workflow state"
    );
  } finally {
    fs.renameSync = originalRenameSync;
  }
  assert.strictEqual(injectedAtRename, true, "rename-window regression did not inject a competing writer");
  assert(renameWindowCompetitor && renameWindowCompetitor.status !== 0,
    "a competing atomic writer entered between the snapshot assertion and rename");
  assert.match(output(renameWindowCompetitor), /locked by live pid|lock acquisition is already in progress/i);
  assert.strictEqual(fs.readFileSync(stateFile, "utf8"), '{"locked-cas":true}\n');

  const transactionReq = tempDir("vp-cross-state-transaction");
  safeArtifacts.writeRequestRootAtomic(transactionReq, "pilot-state.json", '{"gate":"ready"}\n');
  safeArtifacts.writeRequestRootAtomic(transactionReq, "state.json", '{"phase":"S6"}\n');
  const pilotSnapshot = safeArtifacts.readRequestRootFileIfExists(transactionReq, "pilot-state.json", "authoritative pilot state");
  const workflowSnapshot = safeArtifacts.readRequestRootFileIfExists(transactionReq, "state.json", "authoritative workflow state");
  let crossFileCompetitor;
  safeArtifacts.withRequestRootWriteLock(transactionReq, () => {
    safeArtifacts.assertRequestRootFileSnapshotUnchanged(
      transactionReq,
      "pilot-state.json",
      pilotSnapshot,
      "authoritative pilot state"
    );
    crossFileCompetitor = spawnSync(process.execPath, [
      "-e",
      "const safe=require(process.argv[1]);safe.writeRequestRootAtomic(process.argv[2], 'pilot-state.json', process.argv[3]);",
      path.join(repoRoot, "lib", "safe-artifacts.js"),
      transactionReq,
      '{"gate":"changed"}\n'
    ], { cwd: repoRoot, encoding: "utf8", shell: false });
    safeArtifacts.writeRequestRootAtomicIfUnchanged(
      transactionReq,
      "state.json",
      '{"phase":"S7","status":"done"}\n',
      workflowSnapshot,
      "authoritative workflow state"
    );
  });
  assert(crossFileCompetitor && crossFileCompetitor.status !== 0,
    "pilot-state changed between its final assertion and the S7 state commit");
  assert.match(output(crossFileCompetitor), /locked by live pid|lock acquisition is already in progress/i);
  assert.strictEqual(fs.readFileSync(path.join(transactionReq, "pilot-state.json"), "utf8"), '{"gate":"ready"}\n');
  assert.strictEqual(fs.readFileSync(path.join(transactionReq, "state.json"), "utf8"), '{"phase":"S7","status":"done"}\n');

  const staleLockReq = tempDir("vp-stale-atomic-write-lock");
  const staleLockDir = safeArtifacts.atomicWriteLockDirectory(fs.realpathSync(staleLockReq));
  const staleLockFile = path.join(staleLockDir, ".veripilot.lock");
  const staleCreatedAt = new Date(Date.now() - 20_000);
  write(staleLockFile, JSON.stringify({
    schema_version: "veripilot.project_lock.v2",
    req_id: "atomic-write:stale-test",
    owner_pid: 99_999_999,
    owner_token: "a".repeat(48),
    created_at: staleCreatedAt.toISOString(),
    lease_expires_at: new Date(staleCreatedAt.getTime() + 5_000).toISOString()
  }));
  safeArtifacts.writeRequestRootAtomic(staleLockReq, "state.json", '{"recovered":true}\n');
  assert.strictEqual(fs.readFileSync(path.join(staleLockReq, "state.json"), "utf8"), '{"recovered":true}\n');
  assert.strictEqual(fs.existsSync(staleLockFile), false, "dead-owner atomic-write lock was not released after recovery");

  write(staleLockFile, "");
  const oldLockTime = new Date(Date.now() - 60_000);
  fs.utimesSync(staleLockFile, oldLockTime, oldLockTime);
  safeArtifacts.writeRequestRootAtomic(staleLockReq, "pilot-state.json", '{"partial-lock":"recovered"}\n');
  assert.strictEqual(fs.existsSync(staleLockFile), false, "old partial atomic-write lock was not recovered");

  const liveCreatedAt = new Date(Date.now() - 20_000);
  const liveLockText = JSON.stringify({
    schema_version: "veripilot.project_lock.v2",
    req_id: "atomic-write:live-test",
    owner_pid: process.pid,
    owner_token: "b".repeat(48),
    created_at: liveCreatedAt.toISOString(),
    lease_expires_at: new Date(liveCreatedAt.getTime() + 5_000).toISOString()
  });
  write(staleLockFile, liveLockText);
  assert.throws(
    () => safeArtifacts.writeRequestRootAtomic(staleLockReq, "state.json", '{"must-not-overwrite":true}\n'),
    /locked by live pid/i
  );
  assert.strictEqual(fs.readFileSync(staleLockFile, "utf8"), liveLockText,
    "expired lock owned by a live process must be preserved");
  fs.unlinkSync(staleLockFile);

  write(staleLockFile, JSON.stringify({
    schema_version: "veripilot.project_lock.v2",
    req_id: "atomic-write:competing-recovery",
    owner_pid: 99_999_999,
    owner_token: "c".repeat(48),
    created_at: staleCreatedAt.toISOString(),
    lease_expires_at: new Date(staleCreatedAt.getTime() + 5_000).toISOString()
  }));
  const safeModule = path.join(repoRoot, "lib", "safe-artifacts.js");
  const competingRecovery = spawnSync(process.execPath, [
    "-e",
    [
      "const {spawn}=require('child_process');",
      "const [node,safe,req]=process.argv.slice(1);",
      "const worker=\"const safe=require(process.argv[1]);try{safe.writeRequestRootAtomic(process.argv[2],'state.json',process.argv[3]);process.exit(0)}catch(e){console.error(e.message);process.exit(2)}\";",
      "const run=value=>new Promise(resolve=>{const c=spawn(node,['-e',worker,safe,req,value],{stdio:['ignore','ignore','pipe']});let err='';c.stderr.on('data',d=>err+=d);c.on('close',status=>resolve({status,err}));});",
      "Promise.all([run('{\"writer\":1}\\n'),run('{\"writer\":2}\\n')]).then(results=>{console.log(JSON.stringify(results));process.exit(results.some(r=>r.status===0)?0:1)});"
    ].join(""),
    process.execPath,
    safeModule,
    staleLockReq
  ], { cwd: repoRoot, encoding: "utf8", shell: false });
  assert.strictEqual(competingRecovery.status, 0, output(competingRecovery));
  const competingResults = JSON.parse(String(competingRecovery.stdout || "").trim());
  assert(competingResults.some(item => item.status === 0), "no contender recovered the stale atomic-write lock");
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(staleLockReq, "state.json"), "utf8")));
  assert.strictEqual(fs.existsSync(staleLockFile), false, "competing stale recovery left the atomic-write lock held");

  const missingReq = tempDir("vp-atomic-missing-cas");
  const missingSnapshot = safeArtifacts.readRequestRootFileIfExists(missingReq, "pilot-state.json", "authoritative pilot state");
  safeArtifacts.writeRequestRootAtomic(missingReq, "pilot-state.json", '{"created":"elsewhere"}\n');
  assert.throws(
    () => safeArtifacts.writeRequestRootAtomicIfUnchanged(
      missingReq,
      "pilot-state.json",
      '{"stale":"initializer"}\n',
      missingSnapshot,
      "authoritative pilot state"
    ),
    /changed after it was read|concurrent state/i
  );
  assert.strictEqual(fs.readFileSync(path.join(missingReq, "pilot-state.json"), "utf8"), '{"created":"elsewhere"}\n');

  fs.symlinkSync(sentinel, path.join(reqDir, "pilot-state.json"));
  assert.throws(() => safeArtifacts.writeRequestRootAtomic(reqDir, "pilot-state.json", "{}\n"), /symlink/);
  assert.strictEqual(fs.readFileSync(sentinel, "utf8"), "preserve-me\n");

  const cliReq = tempDir("vp-atomic-state-cli");
  fs.symlinkSync(sentinel, path.join(cliReq, "state.json.tmp"));
  let result = run("state.js", ["init", cliReq, "atomic-test", "R1", cliReq]);
  assert.strictEqual(result.status, 0, output(result));
  assert.strictEqual(fs.readFileSync(sentinel, "utf8"), "preserve-me\n");
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(cliReq, "state.json"), "utf8")).req_id, "atomic-test");

  const linkedCliReq = tempDir("vp-atomic-state-linked-cli");
  fs.symlinkSync(sentinel, path.join(linkedCliReq, "state.json"));
  result = run("state.js", ["init", linkedCliReq, "must-fail", "R1", linkedCliReq]);
  assert.notStrictEqual(result.status, 0);
  assert.match(output(result), /symlink/);
  assert.strictEqual(fs.readFileSync(sentinel, "utf8"), "preserve-me\n");
}

function testAppendOnlyWritersRejectPreExistingHardLinks() {
  const sentinel = path.join(tempDir("vp-append-hardlink-sentinel"), "sentinel.jsonl");
  write(sentinel, "preserve-me\n");
  const original = fs.readFileSync(sentinel, "utf8");

  const rootReq = tempDir("vp-append-hardlink-root");
  const rootTarget = safeArtifacts.rootFile(rootReq, "review-events.jsonl");
  if (!createHardLinkOrSkip(sentinel, rootTarget)) return;
  assert.throws(
    () => safeArtifacts.appendRoot(rootReq, "review-events.jsonl", "must-not-append\n"),
    /hard link|exactly one/i
  );
  assert.strictEqual(fs.readFileSync(sentinel, "utf8"), original);

  const evidenceReq = tempDir("vp-append-hardlink-evidence");
  const evidenceTarget = safeArtifacts.rootFile(evidenceReq, "skill-calls.jsonl");
  fs.linkSync(sentinel, evidenceTarget);
  const evidence = run("pilot-evidence.js", [
    "skill-call", evidenceReq,
    "--milestone", "GATE-IR",
    "--phase", "ir_generation_loop",
    "--skill", "veripilot-test",
    "--reason", "hard-link regression"
  ]);
  assert.notStrictEqual(evidence.status, 0);
  assert.match(output(evidence), /hard link|exactly one/i);
  assert.strictEqual(fs.readFileSync(sentinel, "utf8"), original);

  const metricsRoot = tempDir("vp-append-hardlink-metrics");
  const metricsTarget = path.join(metricsRoot, "runtime-metrics.jsonl");
  fs.linkSync(sentinel, metricsTarget);
  assert.throws(
    () => pilotMetrics.appendMetric(metricsRoot, { type: "context_compression", source: "hard-link-test" }),
    /hard link|exactly one/i
  );
  assert.strictEqual(fs.readFileSync(sentinel, "utf8"), original);
}

function testMetricsAppendNeverMutatesAuthoritativeState() {
  const reqDir = tempDir("vp-metrics-state-isolation");
  const stateFile = path.join(reqDir, "pilot-state.json");
  write(path.join(reqDir, "IR.md"), "# request marker\n");
  write(stateFile, "{ malformed authoritative state\n");
  const malformed = fs.readFileSync(stateFile, "utf8");
  pilotMetrics.appendMetric(reqDir, { type: "build", milestone: "M1", duration_ms: 10 });
  assert.strictEqual(fs.readFileSync(stateFile, "utf8"), malformed,
    "metrics must not replace malformed authoritative state");

  write(stateFile, JSON.stringify({ stage: "qa", owner: "workflow" }, null, 2));
  const valid = fs.readFileSync(stateFile, "utf8");
  pilotMetrics.appendMetric(reqDir, { type: "context_compression", window_tokens: 42 });
  assert.strictEqual(fs.readFileSync(stateFile, "utf8"), valid,
    "metrics must not race with or rewrite valid authoritative state");
  const stats = pilotMetrics.computeStats(pilotMetrics.readMetrics(reqDir));
  assert.strictEqual(stats.build.count, 1);
  assert.strictEqual(stats.context_compression.count, 1);

  write(path.join(reqDir, "PilotPlan.md"), "# Pilot Plan\n\n### M1: Metrics fixture\nContains SR:\n- SR-1: metrics\n");
  const trace = run("pilot-trace.js", [reqDir, "--milestone", "M1", "--json"]);
  assert.strictEqual(trace.status, 0, output(trace));
  const traceJson = JSON.parse(trace.stdout);
  assert.strictEqual(traceJson.runtime_metrics.build.count, 1,
    "pilot trace must derive metrics from the append-only log");
  assert.strictEqual(traceJson.runtime_metrics.context_compression.last_window_tokens, 42);
}

function seedRelationsFixture(reqDir) {
  write(path.join(reqDir, "SR.md"), "# Software Requirements\n\n## SR-1\nPreserve state safely.\n");
  write(path.join(reqDir, "PilotPlan.md"), [
    "# Pilot Plan",
    "",
    "## Milestones",
    "",
    "### M1: Safe state",
    "Contains SR:",
    "- SR-1: Preserve state safely.",
    ""
  ].join("\n"));
}

function seedHighRiskReaderFixture(reqDir, project) {
  seedRelationsFixture(reqDir);
  write(path.join(reqDir, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/Index.ets |",
    data: "none",
    permissions: "none",
    acceptance: "| Milestone | SR | Acceptance |\n|---|---|---|\n| M1 | SR-1 | STATE_SAFE_OK |"
  }));
  write(path.join(project, "entry", "Index.ets"), "import x from 'x';\n// STATE_SAFE_OK\n");
  write(path.join(project, "entry", "module.json5"), "{ module: {} }\n");
}

function testHighRiskReadersRejectMalformedAuthoritativeState() {
  const cases = [
    ["pilot-check", "pilot-check.js", req => [req, "--state"]],
    ["pilot-flow", "pilot-flow.js", req => ["next", req]],
    ["pilot-qa", "pilot-qa.js", (req, project) => [req, "--project", project, "--milestone", "M1"]],
    ["pilot-readiness", "pilot-readiness.js", req => [req, "--phase", "plan"]],
    ["pilot-scope", "pilot-scope.js", (req, project) => [req, "--project", project, "--milestone", "M1"]],
    ["static-gate", "static-gate.js", (req, project) => [req, "--project", project, "--milestone", "M1"]],
    ["pilot-evidence", "pilot-evidence.js", req => [
      "granularity-choice", req,
      "--mode", "auto",
      "--selected", "normal",
      "--recommended", "normal",
      "--reason", "keep the milestone boundary stable"
    ]],
    ["ir-lifecycle-auto", "ir-lifecycle.js", req => ["init", req, "--mode", "auto"]]
  ];

  for (const [label, script, args] of cases) {
    const root = tempDir(`vp-${label}-strict-state`);
    const req = path.join(root, "request");
    const project = path.join(root, "project");
    seedHighRiskReaderFixture(req, project);
    const stateFile = path.join(req, "pilot-state.json");
    write(stateFile, "{ malformed authoritative state\n");
    const before = fs.readFileSync(stateFile, "utf8");
    const result = run(script, args(req, project));
    assert.notStrictEqual(result.status, 0, `${label} accepted malformed authoritative state`);
    assert.match(output(result), /authoritative pilot state.*malformed JSON/i, `${label}: ${output(result)}`);
    assert.strictEqual(fs.readFileSync(stateFile, "utf8"), before, `${label} replaced malformed state`);
  }

  const malformedIrReq = tempDir("vp-ir-lifecycle-strict-ir-state");
  write(path.join(malformedIrReq, "IR.md"), "# Present but incomplete IR\n");
  write(path.join(malformedIrReq, "ir-state.json"), "{ malformed authoritative IR state\n");
  const malformedIr = run("ir-lifecycle.js", ["status", malformedIrReq]);
  assert.notStrictEqual(malformedIr.status, 0, "IR lifecycle accepted malformed authoritative IR state");
  assert.match(output(malformedIr), /authoritative IR state.*malformed JSON/i);
}

function testIntegrityModulesRejectMalformedAutoAuthorizationState() {
  const irReq = tempDir("vp-ir-integrity-strict-auto-state");
  confirmedIrForStateTest(irReq);
  const irStateFile = path.join(irReq, "ir-state.json");
  const irState = JSON.parse(fs.readFileSync(irStateFile, "utf8"));
  irState.confirmation_status = "auto_confirmed";
  irState.mode = "auto";
  irState.approval_mode = "auto";
  irState.auto_run_id = "strict-auto-run";
  irState.auto_started_at = new Date(Date.now() - 1000).toISOString();
  write(irStateFile, JSON.stringify(irState, null, 2));
  write(path.join(irReq, "pilot-state.json"), "{ malformed auto authorization state\n");
  const irGate = irIntegrity.inspectGate(irReq);
  assert.strictEqual(irGate.ok, false);
  assert.match(irGate.reason, /authoritative pilot state.*malformed JSON/i);

  const granularityReq = tempDir("vp-granularity-integrity-strict-auto-state");
  const sr = [
    "# Software Requirements", "", "## SR-1", "Preserve state safely.", "",
    "Milestone Granularity: normal", "Recommended: normal",
    "Granularity Source: auto_selected_recommended", "Granularity Reason: stable milestone boundary", ""
  ].join("\n");
  const plan = [
    "# Pilot Plan", "", "Milestone Granularity: normal", "Recommended: normal",
    "Granularity Source: auto_selected_recommended", "Granularity Reason: stable milestone boundary", "",
    "## Milestones", "", "### M1: Safe state", "Contains SR:", "- SR-1: Preserve state safely.", ""
  ].join("\n");
  write(path.join(granularityReq, "SR.md"), sr);
  write(path.join(granularityReq, "PilotPlan.md"), plan);
  write(path.join(granularityReq, "artifacts", "granularity-choice.json"), JSON.stringify({
    schema_version: "veripilot.granularity_choice.v1",
    generated_at: new Date().toISOString(),
    mode: "auto",
    selected: "normal",
    recommended: "normal",
    source: "auto_selected_recommended",
    reason: "stable milestone boundary",
    sr_hash: granularityIntegrity.hashText(sr),
    plan_hash: granularityIntegrity.hashText(plan),
    auto_run_id: "strict-auto-run"
  }, null, 2));
  write(path.join(granularityReq, "pilot-state.json"), "{ malformed auto authorization state\n");
  const granularityGate = granularityIntegrity.inspect(granularityReq);
  assert.strictEqual(granularityGate.ok, false);
  assert.match(granularityGate.reason, /authoritative pilot state.*malformed JSON/i);
}

function authoritativeStateCommands(reqDir) {
  return [
    {
      label: "pilot-auto",
      run: () => run("pilot-auto.js", ["start", reqDir, "--run-id", "state-safety-auto"])
    },
    {
      label: "pilot-review",
      run: () => run("pilot-review.js", [
        "start", reqDir, "--loop", "plan_loop", "--run-id", "state-safety-review"
      ])
    },
    {
      label: "pilot-relations",
      run: () => run("pilot-relations.js", ["validate", reqDir, "--write-state"])
    }
  ];
}

function testAuthoritativeStateWritersFailClosed() {
  for (const commandName of ["pilot-auto", "pilot-review", "pilot-relations"]) {
    const malformedReq = tempDir(`vp-${commandName}-malformed-state`);
    seedRelationsFixture(malformedReq);
    const malformedFile = path.join(malformedReq, "pilot-state.json");
    write(malformedFile, "{ malformed authoritative state\n");
    const malformedBefore = fs.readFileSync(malformedFile, "utf8");
    const malformedCommand = authoritativeStateCommands(malformedReq).find(item => item.label === commandName);
    const malformedResult = malformedCommand.run();
    assert.notStrictEqual(malformedResult.status, 0, `${commandName} accepted malformed state`);
    assert.match(output(malformedResult), /authoritative pilot state.*malformed JSON/i);
    assert.strictEqual(fs.readFileSync(malformedFile, "utf8"), malformedBefore,
      `${commandName} replaced malformed authoritative state`);

    const nonObjectReq = tempDir(`vp-${commandName}-nonobject-state`);
    seedRelationsFixture(nonObjectReq);
    const nonObjectFile = path.join(nonObjectReq, "pilot-state.json");
    write(nonObjectFile, "[]\n");
    const nonObjectCommand = authoritativeStateCommands(nonObjectReq).find(item => item.label === commandName);
    const nonObjectResult = nonObjectCommand.run();
    assert.notStrictEqual(nonObjectResult.status, 0, `${commandName} accepted a non-object state`);
    assert.match(output(nonObjectResult), /authoritative pilot state.*JSON object/i);
    assert.strictEqual(fs.readFileSync(nonObjectFile, "utf8"), "[]\n",
      `${commandName} replaced non-object authoritative state`);

    const directoryReq = tempDir(`vp-${commandName}-directory-state`);
    seedRelationsFixture(directoryReq);
    const directoryFile = path.join(directoryReq, "pilot-state.json");
    fs.mkdirSync(directoryFile);
    const directoryCommand = authoritativeStateCommands(directoryReq).find(item => item.label === commandName);
    const directoryResult = directoryCommand.run();
    assert.notStrictEqual(directoryResult.status, 0, `${commandName} accepted a directory as state`);
    assert.match(output(directoryResult), /authoritative pilot state.*regular non-symlink file/i);
    assert.strictEqual(fs.lstatSync(directoryFile).isDirectory(), true,
      `${commandName} replaced a non-regular authoritative state path`);

    if (process.platform !== "win32") {
      const symlinkReq = tempDir(`vp-${commandName}-symlink-state`);
      seedRelationsFixture(symlinkReq);
      const sentinel = path.join(tempDir(`vp-${commandName}-state-sentinel`), "sentinel.json");
      write(sentinel, '{"sentinel":"preserve"}\n');
      const sentinelBefore = fs.readFileSync(sentinel, "utf8");
      fs.symlinkSync(sentinel, path.join(symlinkReq, "pilot-state.json"));
      const symlinkCommand = authoritativeStateCommands(symlinkReq).find(item => item.label === commandName);
      const symlinkResult = symlinkCommand.run();
      assert.notStrictEqual(symlinkResult.status, 0, `${commandName} accepted symlinked state`);
      assert.match(output(symlinkResult), /authoritative pilot state|symbolic link|symlink/i);
      assert.strictEqual(fs.readFileSync(sentinel, "utf8"), sentinelBefore,
        `${commandName} mutated the symlink target`);
      assert.strictEqual(fs.lstatSync(path.join(symlinkReq, "pilot-state.json")).isSymbolicLink(), true);
    }
  }
}

function testMissingAuthoritativeStateMayInitialize() {
  for (const commandName of ["pilot-auto", "pilot-review", "pilot-relations"]) {
    const reqDir = tempDir(`vp-${commandName}-missing-state`);
    seedRelationsFixture(reqDir);
    const command = authoritativeStateCommands(reqDir).find(item => item.label === commandName);
    const result = command.run();
    assert.strictEqual(result.status, 0, output(result));
    const state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert(state && typeof state === "object" && !Array.isArray(state));
  }
}

function testConfigUpdatesDoNotReplaceMalformedConfig() {
  for (const [script, filename, args] of [
    ["pilot-auto.js", "veripilot-auto-config.json", ["config", "--workspace", null, "--acceptance-limit", "4"]],
    ["pilot-review.js", "veripilot-review-config.json", ["config", "--workspace", null, "--machine-review-limit", "4"]]
  ]) {
    const workspace = tempDir(`vp-${script}-malformed-config`);
    const configFile = path.join(workspace, filename);
    write(configFile, "{ malformed config\n");
    const before = fs.readFileSync(configFile, "utf8");
    const actualArgs = args.map(value => value === null ? workspace : value);
    const result = run(script, actualArgs);
    assert.notStrictEqual(result.status, 0, `${script} replaced malformed config`);
    assert.match(output(result), /config.*malformed JSON/i);
    assert.strictEqual(fs.readFileSync(configFile, "utf8"), before);
  }
}

function confirmedIrForStateTest(reqDir) {
  write(path.join(reqDir, "IR.md"), [
    "# State safety request",
    "", "## Product Overview", "Protect final state decisions.",
    "", "## User Roles", "One local user operates the workflow.",
    "", "## Functional Requirements", "Reject unsafe authoritative state files.",
    "", "## Information Architecture", "One request workspace contains the state.",
    "", "## Data and Interfaces", "JSON files store state.",
    "", "## Permission Matrix", "None.",
    "", "## External Configuration", "None.",
    "", "## Non-Functional Requirements", "State reads fail closed.",
    "", "## Acceptance Criteria", "Unsafe state never authorizes completion.",
    "", "## Technical Notes", "Use no-follow regular-file checks.",
    "", "## Change Log", "Initial safety fixture.", ""
  ].join("\n"));
  let result = run("ir-lifecycle.js", ["init", reqDir, "--status", "draft"]);
  assert.strictEqual(result.status, 0, output(result));
  result = run("ir-lifecycle.js", [
    "confirm", reqDir, "--approval-command", "/veripilot:pilot approve"
  ]);
  assert.strictEqual(result.status, 0, output(result));
}

function testStateCliRejectsUnsafeCompletionStateAndInvalidStatuses() {
  if (process.platform !== "win32") {
    const linkedWorkflowReq = tempDir("vp-linked-workflow-state-read");
    const workflowSentinel = path.join(tempDir("vp-workflow-state-sentinel"), "state.json");
    write(workflowSentinel, '{"phase":"S7","status":"done"}\n');
    fs.symlinkSync(workflowSentinel, path.join(linkedWorkflowReq, "state.json"));
    const linkedGet = run("state.js", ["get", linkedWorkflowReq]);
    assert.notStrictEqual(linkedGet.status, 0, "state get followed a symlinked workflow state");
    assert.match(output(linkedGet), /authoritative workflow state.*regular non-symlink file/i);

    const linkedPilotReq = tempDir("vp-linked-pilot-completion-state");
    confirmedIrForStateTest(linkedPilotReq);
    write(path.join(linkedPilotReq, "state.json"), JSON.stringify({
      phase: "S6", status: "running", target_project: linkedPilotReq
    }));
    const pilotSentinel = path.join(tempDir("vp-pilot-state-sentinel"), "pilot-state.json");
    write(pilotSentinel, '{"stage":"qa_accepted","gate_status":"ready_to_advance"}\n');
    fs.symlinkSync(pilotSentinel, path.join(linkedPilotReq, "pilot-state.json"));
    const linkedAdvance = run("state.js", ["advance", linkedPilotReq, "S7", "done"]);
    assert.notStrictEqual(linkedAdvance.status, 0, "symlinked pilot state reached final completion checks");
    assert.match(output(linkedAdvance), /cannot mark S7\/done: authoritative pilot state.*regular non-symlink file/i);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(linkedPilotReq, "state.json"), "utf8")), {
      phase: "S6", status: "running", target_project: linkedPilotReq
    });
    assert.strictEqual(fs.readFileSync(pilotSentinel, "utf8"),
      '{"stage":"qa_accepted","gate_status":"ready_to_advance"}\n');
  }

  const directoryWorkflowReq = tempDir("vp-directory-workflow-state-read");
  fs.mkdirSync(path.join(directoryWorkflowReq, "state.json"));
  const directoryGet = run("state.js", ["get", directoryWorkflowReq]);
  assert.notStrictEqual(directoryGet.status, 0, "state get accepted a directory as workflow state");
  assert.match(output(directoryGet), /authoritative workflow state.*regular non-symlink file/i);

  const directoryPilotReq = tempDir("vp-directory-pilot-completion-state");
  confirmedIrForStateTest(directoryPilotReq);
  write(path.join(directoryPilotReq, "state.json"), JSON.stringify({
    phase: "S6", status: "running", target_project: directoryPilotReq
  }));
  fs.mkdirSync(path.join(directoryPilotReq, "pilot-state.json"));
  const directoryAdvance = run("state.js", ["advance", directoryPilotReq, "S7", "done"]);
  assert.notStrictEqual(directoryAdvance.status, 0, "directory pilot state reached final completion checks");
  assert.match(output(directoryAdvance), /cannot mark S7\/done: authoritative pilot state.*regular non-symlink file/i);

  const malformedInitReq = tempDir("vp-malformed-workflow-state-init");
  const malformedState = path.join(malformedInitReq, "state.json");
  write(malformedState, "{ malformed workflow state\n");
  const malformedBefore = fs.readFileSync(malformedState, "utf8");
  const malformedInit = run("state.js", ["init", malformedInitReq, "must-fail", "R1", malformedInitReq]);
  assert.notStrictEqual(malformedInit.status, 0, "state init replaced malformed authoritative state");
  assert.match(output(malformedInit), /authoritative workflow state.*malformed JSON/i);
  assert.strictEqual(fs.readFileSync(malformedState, "utf8"), malformedBefore);

  const invalidStatusReq = tempDir("vp-invalid-workflow-status");
  let result = run("state.js", ["init", invalidStatusReq, "invalid-status", "R1", invalidStatusReq]);
  assert.strictEqual(result.status, 0, output(result));
  const stateBefore = fs.readFileSync(path.join(invalidStatusReq, "state.json"), "utf8");
  result = run("state.js", ["advance", invalidStatusReq, "S1", "arbitrary-status"]);
  assert.notStrictEqual(result.status, 0, "state advance persisted an undocumented status");
  assert.match(output(result), /bad status: arbitrary-status/i);
  assert.strictEqual(fs.readFileSync(path.join(invalidStatusReq, "state.json"), "utf8"), stateBefore);
}

function prd({ mappings, data = "none", permissions = "none", acceptance = "" }) {
  return `# PRD

## Feature Kit Mapping Table
| SR | Milestone | Kit | Must output files |
|---|---|---|---|
${mappings}

## Data Structures And Keys
${data}

## Permission Matrix
${permissions}

## Acceptance Checklist
${acceptance}
`;
}

function testVeriKitEnvDoesNotExecuteShellSyntax() {
  const root = tempDir("vp-command-safety");
  const fakeRepo = path.join(root, "VeriPilot");
  const marker = path.join(root, "shell-injection-marker");
  fs.mkdirSync(path.join(fakeRepo, "lib"), { recursive: true });

  const resolved = verikit.resolveVeriKit({
    root: fakeRepo,
    cwd: root,
    homedir: root,
    env: {
      VERIKIT_CLI: `definitely_missing_verikit; touch ${marker}`,
      CLAUDE_CONFIG_DIR: path.join(root, "claude"),
      CLAUDE_PROJECT_DIR: root,
      PATH: process.platform === "win32" ? String(process.env.PATH || "") : "/usr/bin:/bin"
    }
  });

  assert.strictEqual(resolved, null);
  assert.strictEqual(fs.existsSync(marker), false, "VERIKIT_CLI shell syntax must remain literal");
}

function testVeriKitBareCommandStillResolvesFromPath() {
  if (process.platform === "win32") return;
  const root = tempDir("vp-command-resolution");
  const fakeRepo = path.join(root, "VeriPilot");
  const bin = path.join(root, "bin");
  const executable = path.join(bin, "verikit-safe-fixture");
  fs.mkdirSync(path.join(fakeRepo, "lib"), { recursive: true });
  write(executable, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(executable, 0o755);

  const resolved = verikit.resolveVeriKit({
    root: fakeRepo,
    cwd: root,
    homedir: root,
    env: {
      VERIKIT_CLI: "verikit-safe-fixture",
      CLAUDE_CONFIG_DIR: path.join(root, "claude"),
      CLAUDE_PROJECT_DIR: root,
      PATH: bin
    }
  });

  assert.deepStrictEqual(resolved, {
    kind: "command",
    path: "verikit-safe-fixture",
    source: "VERIKIT_CLI"
  });
}

function testContractRejectsAbsoluteAndParentTraversalMappings() {
  for (const [label, unsafePath, expected] of [
    ["parent", "../outside/Index.ets", /parent traversal/i],
    ["absolute", path.join(os.tmpdir(), "outside", "Index.ets"), /absolute paths/i]
  ]) {
    const req = tempDir(`vp-contract-${label}`);
    write(path.join(req, "SR.md"), "## SR-1\nFeature\n");
    write(path.join(req, "PRD.md"), prd({
      mappings: `| SR-1 | M1 | arkui | ${unsafePath} |`,
      acceptance: "| SR | Acceptance |\n|---|---|\n| SR-1 | SAFE_OK |"
    }));
    const result = run("contract-check.js", [req]);
    assert.strictEqual(result.status, 1, output(result));
    assert.match(output(result), expected);
  }
}

function testContractRequiresEverySrSectionCoverage() {
  const req = tempDir("vp-contract-coverage");
  write(path.join(req, "SR.md"), "## SR-1\nFirst\n\n## SR-2\nSecond\n");
  write(path.join(req, "PRD.md"), prd({
    mappings: [
      "| SR-1 | M1 | arkui | entry/src/main/ets/pages/One.ets |",
      "| SR-2 | M2 | arkui | entry/src/main/ets/pages/Two.ets |"
    ].join("\n"),
    data: "| SR | Data |\n|---|---|\n| SR-1 | item_id |",
    permissions: "| SR | Permission |\n|---|---|\n| SR-1 | none |",
    acceptance: "| SR | Acceptance |\n|---|---|\n| SR-1 | ONE_OK |"
  }));
  const result = run("contract-check.js", [req]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /data-structures-and-keys\(missing SR-2\)/);
  assert.match(output(result), /permission-matrix\(missing SR-2\)/);
  assert.match(output(result), /acceptance-checklist\(missing SR-2\)/);
}

function testContractRejectsEmptyAcceptance() {
  const req = tempDir("vp-contract-empty-acceptance");
  write(path.join(req, "SR.md"), "## SR-1\nFeature\n");
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/src/main/ets/pages/Index.ets |",
    acceptance: "| Milestone | SR | Acceptance | Acceptance Level | Evidence |\n|---|---|---|---|---|\n| M1 | SR-1 | | runtime-verified | screenshot |"
  }));
  const result = run("contract-check.js", [req]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /acceptance-checklist\(missing SR-1\)/);
}

function testContractRejectsEmptySrSubsections() {
  const req = tempDir("vp-contract-empty-subsections");
  write(path.join(req, "SR.md"), "## SR-1\nFeature\n");
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/src/main/ets/pages/Index.ets |",
    data: "### SR-1 Data\n",
    permissions: "### SR-1 Permissions\n",
    acceptance: "### SR-1 Acceptance\n"
  }));
  const result = run("contract-check.js", [req]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /data-structures-and-keys\(missing SR-1\)/);
  assert.match(output(result), /permission-matrix\(missing SR-1\)/);
  assert.match(output(result), /acceptance-checklist\(missing SR-1\)/);
}

function testContractDoesNotBorrowNestedNoneAcrossSrs() {
  const req = tempDir("vp-contract-nested-none");
  write(path.join(req, "SR.md"), "## SR-1\nFirst\n\n## SR-2\nSecond\n");
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/One.ets |\n| SR-2 | M2 | arkui | entry/Two.ets |",
    data: "none",
    permissions: "### SR-2 Permissions\nNone",
    acceptance: "| SR | Acceptance |\n|---|---|\n| SR-1 | ONE_OK |\n| SR-2 | TWO_OK |"
  }));
  const result = run("contract-check.js", [req]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /permission-matrix\(missing SR-1\)/);
}

function testContractNoneIsKindAwareAndNeverAcceptance() {
  const req = tempDir("vp-contract-none-kinds");
  write(path.join(req, "SR.md"), "## SR-1\nFeature\n");
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/Index.ets |",
    data: "No permissions",
    permissions: "No data",
    acceptance: "| SR | Acceptance |\n|---|---|\n| SR-1 | None |"
  }));
  const result = run("contract-check.js", [req]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /data-structures-and-keys\(missing SR-1\)/);
  assert.match(output(result), /permission-matrix\(missing SR-1\)/);
  assert.match(output(result), /acceptance-checklist\(missing SR-1\)/);
}

function testContractAcceptsExplicitNoneAndCompleteAcceptance() {
  const req = tempDir("vp-contract-complete");
  write(path.join(req, "SR.md"), "## SR-1\nFirst\n\n### SR-2\nSecond\n");
  write(path.join(req, "PRD.md"), prd({
    mappings: [
      "| SR-1 | M1 | arkui | entry/src/main/ets/pages/One.ets |",
      "| SR-2 | M2 | arkui | entry/src/main/ets/pages/Two.ets |"
    ].join("\n"),
    data: "none",
    permissions: "no new permissions",
    acceptance: [
      "| Milestone | SR | Acceptance |",
      "|---|---|---|",
      "| M1 | SR-1 | ONE_OK |",
      "| M2 | SR-2 | TWO_OK |"
    ].join("\n")
  }));
  const result = run("contract-check.js", [req]);
  assert.strictEqual(result.status, 0, output(result));
}

function testStaticGateRejectsLexicalTraversal() {
  const root = tempDir("vp-static-traversal");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  write(path.join(root, "outside", "Index.ets"), "import x from 'x';\n// OUTSIDE_OK\n");
  fs.mkdirSync(project, { recursive: true });
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | ../outside/Index.ets |",
    acceptance: "| SR | Acceptance |\n|---|---|\n| SR-1 | OUTSIDE_OK |"
  }));
  const result = run("static-gate.js", [req, "--project", project]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /parent traversal/i);
}

function testStaticGateRejectsSymlinkEscape() {
  const root = tempDir("vp-static-symlink");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  const external = path.join(root, "external", "Escape.ets");
  const mapped = path.join(project, "entry", "src", "main", "ets", "pages", "Escape.ets");
  write(external, "import x from 'x';\n// ESCAPE_OK\n");
  fs.mkdirSync(path.dirname(mapped), { recursive: true });
  fs.symlinkSync(external, mapped);
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/src/main/ets/pages/Escape.ets |",
    acceptance: "| SR | Acceptance |\n|---|---|\n| SR-1 | ESCAPE_OK |"
  }));
  const result = run("static-gate.js", [req, "--project", project]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /canonical path escapes the project through a symlink/i);
}

function testStaticGateScopesFilesPermissionsAndAcceptanceByMilestone() {
  const root = tempDir("vp-static-milestone");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  write(path.join(req, "PilotPlan.md"), `# Pilot Plan

## Milestones

### M1: First
- SR-1: current work

### M2: Second
- SR-2: future work
`);
  write(path.join(req, "PRD.md"), prd({
    mappings: [
      "| SR-1 | M1 | arkui | entry/src/main/ets/pages/One.ets |",
      "| SR-2 | M2 | arkui | entry/src/main/ets/pages/Two.ets |"
    ].join("\n"),
    permissions: [
      "| SR | Milestone | Permission |",
      "|---|---|---|",
      "| SR-1 | M1 | ohos.permission.INTERNET |",
      "| SR-2 | M2 | ohos.permission.CAMERA |"
    ].join("\n"),
    acceptance: [
      "| Milestone | SR | Acceptance |",
      "|---|---|---|",
      "| M1 | SR-1 | ONE_OK |",
      "| M2 | SR-2 | TWO_OK |"
    ].join("\n")
  }));
  write(path.join(project, "entry", "src", "main", "ets", "pages", "One.ets"), "import x from 'x';\n// ONE_OK\n");
  write(path.join(project, "entry", "src", "main", "module.json5"), `{
  "module": {
    "requestPermissions": [{ "name": "ohos.permission.INTERNET" }]
  }
}\n`);

  const scoped = run("static-gate.js", [req, "--project", project, "--milestone", "M1"]);
  assert.strictEqual(scoped.status, 0, output(scoped));
  const global = run("static-gate.js", [req, "--project", project]);
  assert.strictEqual(global.status, 1, output(global));

  write(path.join(project, "entry", "src", "main", "ets", "pages", "Two.ets"), "import x from 'x';\n// TWO_OK\n");
  write(path.join(req, "pilot-state.json"), JSON.stringify({
    milestones: { M1: { status: "accepted" }, M2: { status: "in_progress" } }
  }, null, 2));
  write(path.join(project, "entry", "src", "main", "module.json5"), `{
  "module": {
    "requestPermissions": [
      { "name": "ohos.permission.INTERNET" },
      { "name": "ohos.permission.CAMERA" }
    ]
  }
}\n`);
  const second = run("static-gate.js", [req, "--project", project, "--milestone", "M2"]);
  assert.strictEqual(second.status, 0, output(second));
}

function testStaticGatePermissionScopeFollowsAcceptedTopology() {
  const root = tempDir("vp-static-topology-permissions");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  write(path.join(req, "PilotPlan.md"), `# Pilot Plan

## Milestones

### M1: Independent later work
- SR-1: first numbered

### M2: Forward prerequisite
- SR-2: runnable first
`);
  write(path.join(req, "PRD.md"), prd({
    mappings: [
      "| SR-1 | M1 | arkui | entry/src/main/ets/pages/One.ets |",
      "| SR-2 | M2 | arkui | entry/src/main/ets/pages/Two.ets |"
    ].join("\n"),
    permissions: [
      "| SR | Milestone | Permission |",
      "|---|---|---|",
      "| SR-1 | M1 | ohos.permission.INTERNET |",
      "| SR-2 | M2 | ohos.permission.CAMERA |"
    ].join("\n"),
    acceptance: [
      "| Milestone | SR | Acceptance |",
      "|---|---|---|",
      "| M1 | SR-1 | ONE_OK |",
      "| M2 | SR-2 | TWO_OK |"
    ].join("\n")
  }));
  write(path.join(req, "pilot-state.json"), JSON.stringify({
    milestones: { M1: { status: "pending" }, M2: { status: "in_progress" } }
  }, null, 2));
  write(path.join(project, "entry", "src", "main", "ets", "pages", "Two.ets"), "import x from 'x';\n// TWO_OK\n");
  write(path.join(project, "entry", "src", "main", "module.json5"), `{
  module: { requestPermissions: [{ name: "ohos.permission.CAMERA" }] }
}\n`);
  let result = run("static-gate.js", [req, "--project", project, "--milestone", "M2"]);
  assert.strictEqual(result.status, 0, output(result));

  write(path.join(req, "pilot-state.json"), JSON.stringify({
    milestones: { M1: { status: "in_progress" }, M2: { status: "accepted" } }
  }, null, 2));
  write(path.join(project, "entry", "src", "main", "ets", "pages", "One.ets"), "import x from 'x';\n// ONE_OK\n");
  write(path.join(project, "entry", "src", "main", "module.json5"), `{
  module: { requestPermissions: [
    { name: "ohos.permission.INTERNET" },
    { name: "ohos.permission.CAMERA" }
  ] }
}\n`);
  result = run("static-gate.js", [req, "--project", project, "--milestone", "M1"]);
  assert.strictEqual(result.status, 0, output(result));
}

function testStaticGateDoesNotBorrowIdsFromOtherRowsProse() {
  const root = tempDir("vp-static-row-ownership");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  write(path.join(req, "PilotPlan.md"), "# Pilot Plan\n\n## Milestones\n\n### M1: Current\n- SR-1: current\n\n### M2: Other\n- SR-2: other\n");
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/One.ets |",
    permissions: "| SR | Notes | Permission |\n|---|---|---|\n| SR-2 | mentions SR-1 only in prose | ohos.permission.CAMERA |",
    acceptance: "| Milestone | SR | Acceptance |\n|---|---|---|\n| M2 | SR-2 | M1 BORROWED_OK |"
  }));
  write(path.join(project, "entry", "One.ets"), "import x from 'x';\n// BORROWED_OK\n");
  write(path.join(project, "entry", "module.json5"), "{ module: {} }\n");
  const result = run("static-gate.js", [req, "--project", project, "--milestone", "M1"]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /permissions explicitly none/);
  assert.match(output(result), /PRDCHECK anchors.*none/);
}

function testStaticGateDoesNotBorrowFuturePermissionNone() {
  const root = tempDir("vp-static-permission-none");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  write(path.join(req, "PilotPlan.md"), `# Pilot Plan\n\n## Milestones\n\n### M1: First\n- SR-1: current\n\n### M2: Later\n- SR-2: later\n`);
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/src/main/ets/pages/One.ets |",
    permissions: "### M2 permissions\nNone",
    acceptance: "| Milestone | SR | Acceptance |\n|---|---|---|\n| M1 | SR-1 | ONE_OK |"
  }));
  write(path.join(project, "entry", "src", "main", "ets", "pages", "One.ets"), "import x from 'x';\n// ONE_OK\n");
  write(path.join(project, "entry", "src", "main", "module.json5"), "{ module: {} }\n");
  const result = run("static-gate.js", [req, "--project", project, "--milestone", "M1"]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /permissions explicitly none/);
}

function testProjectWalkersIgnoreSymlinkedSourceEvidence() {
  if (process.platform === "win32") return;
  const root = tempDir("vp-source-symlink");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  write(path.join(req, "PilotPlan.md"), `# Pilot Plan\n\n## Milestones\n\n### M1: First\n- SR-1: current\n\n### M2: Later\n- SR-2: later\n`);
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/src/main/ets/pages/One.ets |",
    acceptance: "| Milestone | SR | Acceptance |\n|---|---|---|\n| M1 | SR-1 | CURRENT_OK |\n| M2 | SR-2 | FUTURE_OK |"
  }));
  write(path.join(project, "entry", "src", "main", "ets", "pages", "One.ets"), "import x from 'x';\n");
  const external = path.join(root, "external.ets");
  write(external, "// CURRENT_OK\n// FUTURE_OK\n");
  fs.symlinkSync(external, path.join(project, "entry", "src", "main", "ets", "pages", "Linked.ets"));
  const gate = run("static-gate.js", [req, "--project", project, "--milestone", "M1"]);
  assert.strictEqual(gate.status, 1, output(gate));
  assert.match(output(gate), /PRDCHECK anchors/);
  const scope = run("pilot-scope.js", [req, "--project", project, "--milestone", "M1"]);
  assert.strictEqual(scope.status, 0, output(scope));
}

function testStaticGateReadsOnlyRequestPermissions() {
  const root = tempDir("vp-static-permission-parser");
  const req = path.join(root, "request");
  const project = path.join(root, "project");
  write(path.join(req, "PRD.md"), prd({
    mappings: "| SR-1 | M1 | arkui | entry/Index.ets |",
    permissions: "| SR | Permission |\n|---|---|\n| SR-1 | ohos.permission.INTERNET |",
    acceptance: "| SR | Acceptance |\n|---|---|\n| SR-1 | NETWORK_OK |"
  }));
  write(path.join(project, "entry", "Index.ets"), "import x from 'x';\n// NETWORK_OK\n");
  write(path.join(project, "entry", "module.json5"), `{
  // requestPermissions: [{ name: "ohos.permission.INTERNET" }],
  module: { note: "ohos.permission.CAMERA" }
}\n`);
  let result = run("static-gate.js", [req, "--project", project]);
  assert.strictEqual(result.status, 1, output(result));
  assert.match(output(result), /permissions declared/);
  write(path.join(project, "entry", "module.json5"), `{
  module: {
    note: "ohos.permission.CAMERA",
    requestPermissions: [{ name: "ohos.permission.INTERNET" }]
  }
}\n`);
  result = run("static-gate.js", [req, "--project", project]);
  assert.strictEqual(result.status, 0, output(result));
}

const tests = [
  testAtomicRootWritesIgnoreFixedTempSymlinksAndRejectDestinationSymlinks,
  testAppendOnlyWritersRejectPreExistingHardLinks,
  testMetricsAppendNeverMutatesAuthoritativeState,
  testHighRiskReadersRejectMalformedAuthoritativeState,
  testIntegrityModulesRejectMalformedAutoAuthorizationState,
  testAuthoritativeStateWritersFailClosed,
  testMissingAuthoritativeStateMayInitialize,
  testConfigUpdatesDoNotReplaceMalformedConfig,
  testStateCliRejectsUnsafeCompletionStateAndInvalidStatuses,
  testVeriKitEnvDoesNotExecuteShellSyntax,
  testVeriKitBareCommandStillResolvesFromPath,
  testContractRejectsAbsoluteAndParentTraversalMappings,
  testContractRequiresEverySrSectionCoverage,
  testContractRejectsEmptyAcceptance,
  testContractRejectsEmptySrSubsections,
  testContractDoesNotBorrowNestedNoneAcrossSrs,
  testContractNoneIsKindAwareAndNeverAcceptance,
  testContractAcceptsExplicitNoneAndCompleteAcceptance,
  testStaticGateRejectsLexicalTraversal,
  testStaticGateRejectsSymlinkEscape,
  testStaticGateScopesFilesPermissionsAndAcceptanceByMilestone,
  testStaticGatePermissionScopeFollowsAcceptedTopology,
  testStaticGateDoesNotBorrowIdsFromOtherRowsProse,
  testStaticGateDoesNotBorrowFuturePermissionNone,
  testProjectWalkersIgnoreSymlinkedSourceEvidence,
  testStaticGateReadsOnlyRequestPermissions
];

try {
  for (const test of tests) {
    test();
    console.log(`PASS ${test.name}`);
  }
  console.log(`path-command-safety-test: ${tests.length} PASS`);
} finally {
  for (const dir of tempRoots) fs.rmSync(dir, { recursive: true, force: true });
}
