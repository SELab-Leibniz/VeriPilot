#!/usr/bin/env node
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const runner = require("../lib/capability-runner.js");
const registry = require("../lib/capability-registry.js");
const projectLock = require("../lib/lock.js");
const projectRevision = require("../lib/project-revision.js");
const qaBinding = require("../lib/qa-binding.js");

const repoRoot = path.resolve(__dirname, "..");
const runnerPath = path.join(repoRoot, "lib", "capability-runner.js");
const evidencePath = path.join(repoRoot, "lib", "pilot-evidence.js");
const qaPath = path.join(repoRoot, "lib", "pilot-qa.js");
const devecoCapability = path.join(repoRoot, "adapters", "deveco-cli");

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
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
function parseJson(text) {
  return JSON.parse(String(text || "").trim());
}
function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function writeSuccessfulRunCli(root) {
  const cli = path.join(root, "fake-devecocli-run.js");
  write(cli, `
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("9.9.9"); process.exit(0); }
if (args.includes("--help")) {
  console.log("Commands:");
  for (const command of ["create", "build", "run", "device", "emulator", "log", "docs"]) console.log("  " + command);
  process.exit(0);
}
if (args[0] === "run") { console.log("runtime launched"); process.exit(0); }
process.exit(0);
`);
  return cli;
}
function makeCapability(root) {
  const capability = path.join(root, "fake-capability");
  write(path.join(capability, "bin", "fake.js"), `
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const project = args[args.indexOf("--project") + 1];
const artifacts = args[args.indexOf("--artifacts") + 1];
if (process.env.FAKE_INVALID === "1") {
  console.log(JSON.stringify({ status: "ok", artifacts: [] }));
  process.exit(0);
}
if (process.env.FAKE_MUTATE_SOURCE === "1") {
  fs.writeFileSync(path.join(project, "source-mutated-during-build.ets"), "mutated");
}
fs.mkdirSync(artifacts, { recursive: true });
const log = path.join(artifacts, "build.log");
fs.writeFileSync(log, "BUILD SUCCESSFUL exit_code=0\\n");
let haps;
if (process.env.FAKE_OUTSIDE === "1") {
  haps = [process.platform === "win32" ? process.execPath : "/etc/hosts"];
} else if (process.env.FAKE_PARENT_ESCAPE === "1") {
  haps = [path.join(project, "linked-output", "outside.hap")];
} else {
  haps = ["module-a", "module-b"].map(name => {
    const file = path.join(project, name, "build", "entry-default.hap");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from("UEsDBBQAAAAAAAAAAAAbPY3GlQAAAJUAAAALAAAAbW9kdWxlLmpzb257ImFwcCI6eyJidW5kbGVOYW1lIjoiY29tLmV4YW1wbGUudmVyaXBpbG90IiwidmVyc2lvbkNvZGUiOjEsInZlcnNpb25OYW1lIjoiMS4wLjAifSwibW9kdWxlIjp7Im5hbWUiOiJlbnRyeSIsInR5cGUiOiJlbnRyeSIsImRldmljZVR5cGVzIjpbInBob25lIl19fVBLAwQUAAAAAAAAAAAAIwQoXBEAAAARAAAADwAAAGV0cy9tb2R1bGVzLmFiY1BBTkRBAAAAVkVSSVBJTE9UUEsBAhQAFAAAAAAAAAAAABs9jcaVAAAAlQAAAAsAAAAAAAAAAAAAAAAAAAAAAG1vZHVsZS5qc29uUEsBAhQAFAAAAAAAAAAAACMEKFwRAAAAEQAAAA8AAAAAAAAAAAAAAAAAvgAAAGV0cy9tb2R1bGVzLmFiY1BLBQYAAAAAAgACAHYAAAD8AAAAAAA=", "base64"));
    return file;
  });
}
const extraArtifacts = [];
if (process.env.FAKE_RICH === "1") {
  for (const name of ["screen-a.png", "screen-b.png"]) {
    const file = path.join(artifacts, name);
    fs.writeFileSync(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    extraArtifacts.push({ type: "app_screenshot", path: file });
  }
  const resultFile = path.join(artifacts, "tests.log");
  fs.writeFileSync(resultFile, "tests pass");
  extraArtifacts.push({ type: "test_results", path: resultFile });
}
const artifactMilestone = process.env.FAKE_WRONG_MILESTONE === "1" ? "M2" : undefined;
console.log(JSON.stringify({
  schema_version: "veripilot.adapter_result.v1",
  status: "ok",
  artifacts: [
    { type: "build_log", path: log, milestone: artifactMilestone },
    ...haps.map(file => ({ type: "hap_artifact", path: file, milestone: artifactMilestone })),
    ...extraArtifacts
  ],
  warnings: [],
  errors: []
}));
`);
  write(path.join(capability, "veripilot.capability.json"), JSON.stringify({
    schema_version: "veripilot.capability.v1",
    id: "fake.integrity",
    name: "Fake Integrity Adapter",
    kind: "test-adapter",
    version: "1.0.0",
    commands: {
      build: {
        argv: ["node", "${capability_dir}/bin/fake.js", "build", "--project", "${project}", "--artifacts", "${artifacts}"],
        side_effects: ["write_project_build_cache", "write_artifacts"],
        evidence: ["build_log", "hap_artifact"],
        output_schema: "veripilot.adapter_result.v1"
      }
    }
  }, null, 2));
  return capability;
}
function runCapability(capability, claudeRoot, project, req, lockToken, extraEnv = {}) {
  return spawnSync(process.execPath, [
    runnerPath,
    capability,
    "build",
    "--project", project,
    "--req-dir", path.relative(claudeRoot, req),
    "--artifacts", "adapter-output",
    "--milestone", "M1",
    "--archive-evidence",
    "--lock-token", lockToken,
    "--json"
  ], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: claudeRoot, ...extraEnv }
  });
}

function runActualDevecoCapability(claudeRoot, project, req, lockToken, cli) {
  return spawnSync(process.execPath, [
    runnerPath,
    devecoCapability,
    "run",
    "--project", project,
    "--req-dir", path.relative(claudeRoot, req),
    "--artifacts", "adapter-output",
    "--milestone", "M1",
    "--archive-evidence",
    "--lock-token", lockToken,
    "--json"
  ], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDE_PROJECT_DIR: claudeRoot,
      DEVECOCLI: cli,
      DEVECO_STUDIO_HOME: path.join(claudeRoot, "missing-studio"),
      HARMONY_SDK_HOME: path.join(claudeRoot, "missing-sdk")
    }
  });
}

function testCreateUsesParentLockWithoutTouchingEmptyTarget() {
  const root = tempDir("vp-cap-create-lock");
  try {
    const parent = path.join(root, "projects");
    const target = path.join(parent, "new-project");
    const req = path.join(root, "claude", "VeriPilotWorkspace", "req-create");
    const capability = path.join(root, "create-capability");
    fs.mkdirSync(parent, { recursive: true });
    fs.mkdirSync(req, { recursive: true });
    write(path.join(capability, "bin", "create.js"), `
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const project = args[args.indexOf("--project") + 1];
if (fs.existsSync(project) && fs.readdirSync(project).length) {
  console.log(JSON.stringify({ schema_version: "veripilot.adapter_result.v1", status: "failed", artifacts: [], errors: ["target was not empty"] }));
  process.exit(1);
}
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(project, "created.txt"), "created");
console.log(JSON.stringify({ schema_version: "veripilot.adapter_result.v1", status: "ok", artifacts: [], warnings: [], errors: [] }));
`);
    write(path.join(capability, "veripilot.capability.json"), JSON.stringify({
      schema_version: "veripilot.capability.v1",
      id: "fake.create",
      name: "Fake Create Adapter",
      kind: "test-adapter",
      version: "1.0.0",
      commands: {
        create: {
          argv: ["node", "${capability_dir}/bin/create.js", "--project", "${project}"],
          side_effects: ["write_project"],
          output_schema: "veripilot.adapter_result.v1"
        }
      }
    }, null, 2));
    const lock = projectLock.acquireLock(parent, path.basename(req), process.pid);
    assert.strictEqual(fs.existsSync(target), false, "parent lock must not create or dirty the target directory");
    const result = spawnSync(process.execPath, [
      runnerPath, capability, "create",
      "--project", target,
      "--req-dir", req,
      "--lock-token", lock.owner_token,
      "--json"
    ], { cwd: repoRoot, encoding: "utf8" });
    assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.strictEqual(fs.readFileSync(path.join(target, "created.txt"), "utf8"), "created");
    projectLock.releaseLock(parent, path.basename(req), { token: lock.owner_token });
    const projectLease = projectLock.acquireLock(target, path.basename(req), process.pid);
    projectLock.releaseLock(target, path.basename(req), { token: projectLease.owner_token });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testOutputSchemaValidation() {
  const good = runner.validateAdapterOutput({
    schema_version: "veripilot.adapter_result.v1",
    status: "ok",
    artifacts: [{ type: "build_log", path: "/tmp/build.log" }]
  }, "veripilot.adapter_result.v1", ["build_log"]);
  assert.strictEqual(good.ok, true);
  const bad = runner.validateAdapterOutput({ status: "ok", artifacts: [] }, "veripilot.adapter_result.v1", ["build_log"]);
  assert.strictEqual(bad.ok, false);
  assert(bad.errors.some(error => error.includes("schema_version")));
  assert(bad.errors.some(error => error.includes("missing declared evidence")));
  for (const type of registry.EVIDENCE_TYPES) {
    const parity = runner.validateAdapterOutput({
      schema_version: "veripilot.adapter_result.v1",
      status: "ok",
      artifacts: [{ type, path: "/tmp/evidence" }]
    }, "veripilot.adapter_result.v1", [type]);
    assert.strictEqual(parity.ok, true, `${type}: ${parity.errors.join("; ")}`);
  }
  const unsupported = runner.validateAdapterOutput({
    schema_version: "veripilot.adapter_result.v1",
    status: "ok",
    artifacts: [{ type: "stage_task_summary", path: "/tmp/evidence" }]
  }, "veripilot.adapter_result.v1", []);
  assert.strictEqual(unsupported.ok, false);
  const missingSchemaManifest = registry.validateManifest({
    schema_version: "veripilot.capability.v1",
    id: "fake.no-schema",
    name: "No Schema",
    kind: "test",
    version: "1",
    commands: { build: { argv: ["node", "fake.js"], side_effects: ["write_project_build_cache"] } }
  });
  assert.strictEqual(missingSchemaManifest.ok, false);
  assert(missingSchemaManifest.errors.some(error => error.includes("commands.build must use output_schema")));
}

function testProjectRevisionIncludesUserNamedAndHiddenDirectories() {
  const root = tempDir("vp-project-revision");
  try {
    write(path.join(root, "vendor", "input.ets"), "one");
    write(path.join(root, "workspace", "input.ets"), "one");
    write(path.join(root, ".custom-source", "config.json"), "{\"value\":1}");
    write(path.join(root, "entry", "src", "main", "resources", "rawfile", "artifacts", "payload.json"), "one");
    write(path.join(root, "entry", "src", "main", "ets", "build", "Feature.ets"), "one");
    const first = projectRevision.projectSourceRevision(root).hash;
    write(path.join(root, "vendor", "input.ets"), "two");
    const second = projectRevision.projectSourceRevision(root).hash;
    assert.notStrictEqual(second, first, "a user vendor directory must remain part of the source revision");
    write(path.join(root, ".custom-source", "config.json"), "{\"value\":2}");
    const third = projectRevision.projectSourceRevision(root).hash;
    assert.notStrictEqual(third, second, "unknown hidden source/config directories must remain revision-bound");
    write(path.join(root, "entry", "src", "main", "resources", "rawfile", "artifacts", "payload.json"), "two");
    const fourth = projectRevision.projectSourceRevision(root).hash;
    assert.notStrictEqual(fourth, third, "nested source directories named artifacts must remain revision-bound");
    write(path.join(root, "entry", "src", "main", "ets", "build", "Feature.ets"), "two");
    const fifth = projectRevision.projectSourceRevision(root).hash;
    assert.notStrictEqual(fifth, fourth, "nested source directories named build must remain revision-bound");
    write(path.join(root, "build", "generated.bin"), "generated");
    assert.strictEqual(projectRevision.projectSourceRevision(root).hash, fifth, "known generated root build output must be excluded");
    write(path.join(root, "feature", "src", "main", "Feature.ets"), "module source");
    write(path.join(root, "feature", "build-profile.json5"), "{}");
    const moduleSource = projectRevision.projectSourceRevision(root).hash;
    write(path.join(root, "feature", "build", "generated.bin"), "generated");
    assert.strictEqual(projectRevision.projectSourceRevision(root).hash, moduleSource,
      "a recognized module build directory must be excluded as generated output");
    if (process.platform !== "win32") {
      const outside = tempDir("vp-project-revision-outside");
      try {
        fs.symlinkSync(outside, path.join(root, "linked-source"), "dir");
        assert.throws(() => projectRevision.projectSourceRevision(root), /unsupported symlink/,
          "project revision must reject source symlinks instead of silently omitting them");
      } finally {
        fs.rmSync(path.join(root, "linked-source"), { force: true });
        fs.rmSync(outside, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testRevisionDigestsUseLocaleIndependentCodeUnitOrder() {
  const root = tempDir("vp-revision-code-unit-order");
  try {
    const project = path.join(root, "project");
    const request = path.join(root, "request");
    write(path.join(project, "z.ets"), "z");
    write(path.join(project, "ä.ets"), "umlaut");
    write(path.join(request, "artifacts", "m1-a-b.json"), "hyphen-evidence");
    write(path.join(request, "artifacts", "m1-a_b.json"), "underscore-evidence");

    const rawHash = value => crypto.createHash("sha256").update(value).digest("hex");
    const expectedProject = crypto.createHash("sha256");
    for (const [name, contents] of [["z.ets", "z"], ["ä.ets", "umlaut"]]) {
      expectedProject.update(name).update("\0").update(rawHash(contents)).update("\n");
    }
    assert.strictEqual(projectRevision.projectSourceRevision(project).hash, expectedProject.digest("hex"));

    const expectedEvidence = crypto.createHash("sha256");
    for (const [name, contents] of [
      ["artifacts/m1-a-b.json", "hyphen-evidence"],
      ["artifacts/m1-a_b.json", "underscore-evidence"]
    ]) {
      expectedEvidence.update(name).update("\0").update(rawHash(contents)).update("\n");
    }
    assert.strictEqual(
      qaBinding.milestoneEvidenceRevision(request, "M1", []).hash,
      expectedEvidence.digest("hex")
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testColocatedRequestMetadataDoesNotSelfInvalidateSourceRevision() {
  const root = tempDir("vp-colocated-request-project");
  try {
    const source = path.join(root, "entry", "src", "main", "Index.ets");
    write(source, "source revision one\n");
    write(path.join(root, "IR.md"), "request contract one\n");
    write(path.join(root, "pilot-state.json"), JSON.stringify({ stage: "build" }));
    const options = { requestDir: root };
    const first = projectRevision.projectSourceRevision(root, options);

    write(path.join(root, "README.md"), "generated navigation\n");
    write(path.join(root, "qa-report.md"), "Decision: accepted\n");
    write(path.join(root, "pilot-state.json"), JSON.stringify({ stage: "qa", updated_at: new Date().toISOString() }));
    const afterWorkflowWrites = projectRevision.projectSourceRevision(root, options);
    assert.strictEqual(afterWorkflowWrites.hash, first.hash,
      "workflow-owned root metadata must not make a colocated project stale immediately");
    assert.strictEqual(afterWorkflowWrites.file_count, first.file_count);

    write(source, "source revision two\n");
    assert.notStrictEqual(projectRevision.projectSourceRevision(root, options).hash, first.hash,
      "actual colocated project source must remain revision-bound");

    const unscoped = projectRevision.projectSourceRevision(root).hash;
    write(path.join(root, "IR.md"), "request contract two\n");
    assert.notStrictEqual(projectRevision.projectSourceRevision(root).hash, unscoped,
      "request metadata exclusions must only apply when the caller identifies a colocated request");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testValidatedRunnerProvenanceAndUniqueArchives() {
  const root = tempDir("vp-cap-integrity");
  try {
    const claudeRoot = path.join(root, "claude-project");
    const project = path.join(root, "external-project");
    const req = path.join(claudeRoot, "VeriPilotWorkspace", "req-1");
    fs.mkdirSync(req, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    for (const moduleName of ["module-a", "module-b"]) {
      write(path.join(project, moduleName, "build-profile.json5"), "{}\n");
      write(path.join(project, moduleName, "src", "main", "Index.ets"), "// module source\n");
    }
    const capability = makeCapability(root);
    const lock = projectLock.acquireLock(project, path.basename(req), process.pid);
    const denied = runCapability(capability, claudeRoot, project, req, "");
    assert.notStrictEqual(denied.status, 0);
    assert.match(parseJson(denied.stdout).error, /owner token/i);
    const result = runCapability(capability, claudeRoot, project, req, lock.owner_token);
    assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const output = parseJson(result.stdout);
    assert.strictEqual(output.output_validation.ok, true);
    assert.strictEqual(output.archived_evidence.every(item => item.ok), true);
    assert.strictEqual(output.artifacts_dir, undefined);
    const artifactDir = path.join(req, "artifacts");
    const hapFiles = fs.readdirSync(artifactDir).filter(name => name.endsWith(".hap"));
    assert.strictEqual(hapFiles.length, 2, `expected two collision-safe HAPs, got ${hapFiles.join(", ")}`);
    assert.notStrictEqual(hapFiles[0], hapFiles[1]);
    assert.strictEqual(fs.existsSync(path.join(project, "VeriPilotWorkspace")), false, "request path must stay under Claude project root");
    const calls = fs.readFileSync(path.join(artifactDir, "capability-calls.jsonl"), "utf8").trim().split(/\r?\n/).map(JSON.parse);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].record_source, "capability-runner");
    assert.strictEqual(calls[0].output_validation.ok, true);
    assert.match(calls[0].run_id, /^[0-9a-f-]{36}$/i);
    assert.strictEqual(calls[0].run_id, output.run_id);
    assert(output.archived_evidence.every(item => /^artifacts\//.test(item.destination) && /^[a-f0-9]{64}$/.test(item.sha256)));
    const secondResult = runCapability(capability, claudeRoot, project, req, lock.owner_token);
    assert.strictEqual(secondResult.status, 0, `${secondResult.stdout}\n${secondResult.stderr}`);
    const repeatedHaps = fs.readdirSync(artifactDir).filter(name => name.endsWith(".hap"));
    assert.strictEqual(repeatedHaps.length, 4, "repeated runs must not overwrite prior archived evidence");
    for (let i = 0; i < 2; i++) {
      const rich = runCapability(capability, claudeRoot, project, req, lock.owner_token, { FAKE_RICH: "1" });
      assert.strictEqual(rich.status, 0, `${rich.stdout}\n${rich.stderr}`);
    }
    assert.strictEqual(fs.readdirSync(artifactDir).filter(name => /app-screenshot.*\.png$/.test(name)).length, 4,
      "multiple and repeated screenshots must retain distinct archives");
    assert.strictEqual(fs.readdirSync(artifactDir).filter(name => /test-result.*\.log$/.test(name)).length, 2,
      "repeated test results must retain distinct archives");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testRealDevecoRunLogArchivesIntoDistinctClassifiableEvidence() {
  const root = tempDir("vp-real-deveco-run-archive");
  try {
    const claudeRoot = path.join(root, "claude-project");
    const project = path.join(root, "external-project");
    const req = path.join(claudeRoot, "VeriPilotWorkspace", "req-run");
    const plan = "# Pilot Plan\n\n## Milestones\n\n### M1: Runtime\n- SR-1: launch the app\n";
    const prd = "# PRD\n\n## Feature Kit Mapping Table\n| SR | Milestone | Kit | Must output files |\n|---|---|---|---|\n| SR-1 | M1 | arkui | entry/Index.ets |\n";
    write(path.join(req, "PilotPlan.md"), plan);
    write(path.join(req, "PRD.md"), prd);
    write(path.join(req, "prd-status.md"), "| SR | build |\n|---|---|\n| SR-1 | PASS |\n");
    write(path.join(req, "pilot-state.json"), JSON.stringify({
      approved_plan_hash: hashText(plan),
      current_milestone: "M1",
      milestones: { M1: { status: "in_progress", srs: ["SR-1"] } }
    }, null, 2));
    write(path.join(project, "entry", "Index.ets"), "// runtime fixture\n");
    const cli = writeSuccessfulRunCli(root);
    const lock = projectLock.acquireLock(project, path.basename(req), process.pid);
    const result = runActualDevecoCapability(claudeRoot, project, req, lock.owner_token, cli);
    assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const output = parseJson(result.stdout);
    assert.strictEqual(output.output_validation.ok, true);
    const sourceLog = path.join(claudeRoot, "adapter-output", "run.log");
    const sourceText = fs.readFileSync(sourceLog, "utf8");
    assert.match(sourceText, /Command: devecocli run\b/);
    assert.match(sourceText, /Exit Code: 0\b/);

    const verify = output.archived_evidence.find(item => item.type === "verify_output");
    const tests = output.archived_evidence.find(item => item.type === "test_results");
    assert(verify && verify.ok, JSON.stringify(output.archived_evidence));
    assert(tests && tests.ok, JSON.stringify(output.archived_evidence));
    assert.match(path.basename(verify.destination), /verify-output/);
    assert.match(path.basename(tests.destination), /test-result/);
    assert.notStrictEqual(verify.destination, tests.destination);
    assert.strictEqual(fs.readFileSync(path.join(req, verify.destination), "utf8"), sourceText);
    assert.strictEqual(fs.readFileSync(path.join(req, tests.destination), "utf8"), sourceText);

    spawnSync(process.execPath, [qaPath, req, "--project", project, "--milestone", "M1", "--write", "--auto"], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    const report = fs.readFileSync(path.join(req, "qa-report.md"), "utf8");
    assert.match(report, /PASS artifacts include verify output/);
    assert.match(report, /PASS artifacts include install acceptance output/);
    assert.match(report, /PASS artifacts include test results/);
    assert.match(report, new RegExp(`verify_output: artifacts/${path.basename(verify.destination)}`));
    assert.match(report, new RegExp(`test_results: artifacts/${path.basename(tests.destination)}`));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testInvalidOutputAndArchiveEscapeFailClosed() {
  const root = tempDir("vp-cap-fail-closed");
  try {
    const claudeRoot = path.join(root, "claude-project");
    const project = path.join(root, "external-project");
    const req = path.join(claudeRoot, "VeriPilotWorkspace", "req-2");
    fs.mkdirSync(req, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    const capability = makeCapability(root);
    const lock = projectLock.acquireLock(project, path.basename(req), process.pid);
    let result = runCapability(capability, claudeRoot, project, req, lock.owner_token, { FAKE_INVALID: "1" });
    assert.notStrictEqual(result.status, 0);
    let output = parseJson(result.stdout);
    assert.strictEqual(output.output_validation.ok, false);
    result = runCapability(capability, claudeRoot, project, req, lock.owner_token, { FAKE_MUTATE_SOURCE: "1" });
    assert.notStrictEqual(result.status, 0);
    output = parseJson(result.stdout);
    assert.match(output.error, /source inputs changed during build/);
    fs.unlinkSync(path.join(project, "source-mutated-during-build.ets"));
    result = runCapability(capability, claudeRoot, project, req, lock.owner_token, { FAKE_OUTSIDE: "1" });
    assert.notStrictEqual(result.status, 0);
    output = parseJson(result.stdout);
    assert(output.archived_evidence.some(item => item.ok === false && item.reason.includes("outside")));
    result = runCapability(capability, claudeRoot, project, req, lock.owner_token, { FAKE_WRONG_MILESTONE: "1" });
    assert.notStrictEqual(result.status, 0);
    output = parseJson(result.stdout);
    assert(output.archived_evidence.some(item => item.ok === false && item.reason.includes("does not match requested milestone")));
    if (process.platform !== "win32") {
      const outside = path.join(root, "outside");
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, "outside.hap"), "outside");
      fs.symlinkSync(outside, path.join(project, "linked-output"), "dir");
      result = runCapability(capability, claudeRoot, project, req, lock.owner_token, { FAKE_PARENT_ESCAPE: "1" });
      assert.notStrictEqual(result.status, 0);
      output = parseJson(result.stdout);
      assert.match(output.error, /unsupported symlink/, "a project source symlink must fail closed before the adapter can follow it");
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testEvidenceDestinationSymlinkRejected() {
  if (process.platform === "win32") return;
  const root = tempDir("vp-evidence-symlink");
  try {
    const req = path.join(root, "req");
    const artifacts = path.join(req, "artifacts");
    const source = path.join(root, "build.log");
    const outside = path.join(root, "outside.log");
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(source, "BUILD SUCCESSFUL");
    fs.writeFileSync(outside, "preserve-me");
    fs.symlinkSync(outside, path.join(artifacts, "m1-build.log"));
    const result = spawnSync(process.execPath, [evidencePath, "copy", req, "--type", "build_log", "--source", source, "--milestone", "M1"], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, /symlink/i);
    assert.strictEqual(fs.readFileSync(outside, "utf8"), "preserve-me");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testCapabilityCallAppendRejectsPreExistingHardLink() {
  const root = tempDir("vp-capability-hardlink");
  try {
    const claudeRoot = path.join(root, "claude-project");
    const project = path.join(root, "external-project");
    const req = path.join(claudeRoot, "VeriPilotWorkspace", "req-hardlink");
    const artifacts = path.join(req, "artifacts");
    fs.mkdirSync(artifacts, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    const sentinel = path.join(root, "sentinel.jsonl");
    write(sentinel, "preserve-me\n");
    if (!createHardLinkOrSkip(sentinel, path.join(artifacts, "capability-calls.jsonl"))) return;
    const original = fs.readFileSync(sentinel, "utf8");
    const capability = makeCapability(root);
    const lock = projectLock.acquireLock(project, path.basename(req), process.pid);
    const result = runCapability(capability, claudeRoot, project, req, lock.owner_token);
    assert.notStrictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(parseJson(result.stdout).error, /hard link|exactly one/i);
    assert.strictEqual(fs.readFileSync(sentinel, "utf8"), original);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testCapabilityCallRejectsMalformedAuthoritativeState() {
  const root = tempDir("vp-capability-malformed-state");
  try {
    const claudeRoot = path.join(root, "claude-project");
    const project = path.join(root, "external-project");
    const req = path.join(claudeRoot, "VeriPilotWorkspace", "req-malformed-state");
    fs.mkdirSync(req, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    const stateFile = path.join(req, "pilot-state.json");
    write(stateFile, "{ malformed authoritative state\n");
    const before = fs.readFileSync(stateFile, "utf8");
    const capability = makeCapability(root);
    const lock = projectLock.acquireLock(project, path.basename(req), process.pid);
    const result = runCapability(capability, claudeRoot, project, req, lock.owner_token);
    assert.notStrictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(parseJson(result.stdout).error, /authoritative pilot state.*malformed JSON/i);
    assert.strictEqual(fs.readFileSync(stateFile, "utf8"), before,
      "capability provenance must not replace malformed authoritative state");
    assert.strictEqual(fs.existsSync(path.join(req, "artifacts", "capability-calls.jsonl")), false,
      "capability provenance must not be recorded without a trustworthy state binding");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testEvidenceRejectsFilenameOnlyBinaryClaims() {
  const root = tempDir("vp-evidence-signatures");
  try {
    const req = path.join(root, "req");
    const fakeHap = path.join(root, "fake.hap");
    const fakePng = path.join(root, "fake.png");
    write(fakeHap, "plain text is not a HAP");
    write(fakePng, "plain text is not a screenshot");
    let result = spawnSync(process.execPath, [
      evidencePath, "copy", req, "--type", "hap_artifact", "--source", fakeHap, "--milestone", "M1"
    ], { cwd: repoRoot, encoding: "utf8" });
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, /HAP.*ZIP/i);
    result = spawnSync(process.execPath, [
      evidencePath, "screenshot", req, "--source", fakePng, "--milestone", "M1"
    ], { cwd: repoRoot, encoding: "utf8" });
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, /PNG|screenshot.*invalid/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const tests = [
  testOutputSchemaValidation,
  testProjectRevisionIncludesUserNamedAndHiddenDirectories,
  testRevisionDigestsUseLocaleIndependentCodeUnitOrder,
  testColocatedRequestMetadataDoesNotSelfInvalidateSourceRevision,
  testCreateUsesParentLockWithoutTouchingEmptyTarget,
  testValidatedRunnerProvenanceAndUniqueArchives,
  testRealDevecoRunLogArchivesIntoDistinctClassifiableEvidence,
  testInvalidOutputAndArchiveEscapeFailClosed,
  testEvidenceDestinationSymlinkRejected,
  testCapabilityCallAppendRejectsPreExistingHardLink,
  testCapabilityCallRejectsMalformedAuthoritativeState,
  testEvidenceRejectsFilenameOnlyBinaryClaims
];
for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}
console.log(`capability-integrity-test: ${tests.length} PASS`);
