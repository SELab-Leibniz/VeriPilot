#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const workspaceConfig = require("../lib/workspace-config.js");

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

function withEnv(values, fn) {
  const old = {};
  for (const key of Object.keys(values)) {
    old[key] = process.env[key];
    if (values[key] === null) delete process.env[key];
    else process.env[key] = values[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(values)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  }
}

function normalize(p) {
  return path.resolve(p);
}

function testDefaultWorkspaceRoot() {
  const root = tempDir("vpcfg-default");
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: null,
    VERIPILOT_PROJECT_ROOT: null,
    VERIPILOT_REQ_DIR: null
  }, () => {
    const resolved = workspaceConfig.resolveWorkspaceRoot({});
    assert.strictEqual(resolved, normalize(path.join(root, "VeriPilotWorkspace")));
    assert.strictEqual(workspaceConfig.resolveProjectRoot({}), normalize(root));
  });
}

function testConfigBeatsEnvAndArgs() {
  const root = tempDir("vpcfg-config");
  fs.mkdirSync(path.join(root, "VeriPilotWorkspace"), { recursive: true });
  fs.writeFileSync(path.join(root, "VeriPilotWorkspace", "veripilot-config.json"), JSON.stringify({
    workspaceRoot: "ConfiguredWorkspace",
    projectRoot: "ConfiguredProject"
  }));
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: path.join(root, "EnvWorkspace"),
    VERIPILOT_PROJECT_ROOT: path.join(root, "EnvProject"),
    VERIPILOT_REQ_DIR: null
  }, () => {
    const explicitWorkspace = path.join(root, "ArgWorkspace");
    const explicitProject = path.join(root, "ArgProject");
    assert.strictEqual(
      workspaceConfig.resolveWorkspaceRoot({ workspace: explicitWorkspace }),
      normalize(path.join(root, "ConfiguredWorkspace"))
    );
    assert.strictEqual(
      workspaceConfig.resolveProjectRoot({ project: explicitProject }),
      normalize(path.join(root, "ConfiguredProject"))
    );
  });
}

function testRcConfigBootstrapsBeforeWorkspaceExists() {
  const root = tempDir("vpcfg-rc");
  fs.writeFileSync(path.join(root, ".veripilotrc.json"), JSON.stringify({
    workspaceRoot: ".vp",
    projectRoot: "HarmonyApp"
  }));
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: null,
    VERIPILOT_PROJECT_ROOT: null,
    VERIPILOT_REQ_DIR: null
  }, () => {
    assert.strictEqual(workspaceConfig.resolveWorkspaceRoot({}), normalize(path.join(root, ".vp")));
    assert.strictEqual(workspaceConfig.resolveProjectRoot({}), normalize(path.join(root, "HarmonyApp")));
  });
}

function testSnakeCaseConfigKeys() {
  const root = tempDir("vpcfg-snake");
  fs.writeFileSync(path.join(root, ".veripilotrc.json"), JSON.stringify({
    workspace_root: "SnakeWorkspace",
    project_root: "SnakeProject"
  }));
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: null,
    VERIPILOT_PROJECT_ROOT: null,
    VERIPILOT_REQ_DIR: null
  }, () => {
    assert.strictEqual(workspaceConfig.resolveWorkspaceRoot({}), normalize(path.join(root, "SnakeWorkspace")));
    assert.strictEqual(workspaceConfig.resolveProjectRoot({}), normalize(path.join(root, "SnakeProject")));
  });
}

function testEnvBeatsArgsWhenConfigAbsent() {
  const root = tempDir("vpcfg-env");
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: path.join(root, "EnvWorkspace"),
    VERIPILOT_PROJECT_ROOT: path.join(root, "EnvProject"),
    VERIPILOT_REQ_DIR: null
  }, () => {
    assert.strictEqual(
      workspaceConfig.resolveWorkspaceRoot({ workspace: path.join(root, "ArgWorkspace") }),
      normalize(path.join(root, "EnvWorkspace"))
    );
    assert.strictEqual(
      workspaceConfig.resolveProjectRoot({ project: path.join(root, "ArgProject") }),
      normalize(path.join(root, "EnvProject"))
    );
  });
}

function testReqDirResolutionAndDetection() {
  const root = tempDir("vpcfg-req");
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: null,
    VERIPILOT_PROJECT_ROOT: null,
    VERIPILOT_REQ_DIR: null
  }, () => {
    const reqDir = workspaceConfig.resolveReqDir("20260629-demo");
    assert.strictEqual(reqDir, normalize(path.join(root, "VeriPilotWorkspace", "20260629-demo")));
    assert.strictEqual(workspaceConfig.workspaceForReq(reqDir), normalize(path.join(root, "VeriPilotWorkspace")));
    assert.strictEqual(workspaceConfig.looksLikeReqDir(reqDir), true);
    assert.strictEqual(workspaceConfig.looksLikeReqDir(path.join(root, "VeriPilotWorkspace")), false);
  });
}

function testReqDirEnvOverride() {
  const root = tempDir("vpcfg-reqenv");
  const req = path.join(root, "CustomReq");
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: null,
    VERIPILOT_PROJECT_ROOT: null,
    VERIPILOT_REQ_DIR: req
  }, () => {
    assert.strictEqual(workspaceConfig.resolveReqDir("ignored"), normalize(req));
  });
}

function testWorkspacePathAndIgnoreRules() {
  const root = tempDir("vpcfg-ignore");
  withEnv({
    CLAUDE_PROJECT_DIR: root,
    VERIPILOT_WORKSPACE_ROOT: null,
    VERIPILOT_PROJECT_ROOT: null,
    VERIPILOT_REQ_DIR: null
  }, () => {
    const workspaceRoot = workspaceConfig.resolveWorkspaceRoot({});
    assert.strictEqual(workspaceConfig.isWorkspacePath(path.join(workspaceRoot, "req", "IR.md")), true);
    assert.strictEqual(workspaceConfig.isWorkspacePath(path.join(root, "entry", "Index.ets")), false);
    assert.strictEqual(workspaceConfig.shouldIgnoreProjectEntry("VeriPilotWorkspace"), true);
    assert.strictEqual(workspaceConfig.shouldIgnoreProjectEntry("build"), true);
    assert.strictEqual(workspaceConfig.shouldIgnoreProjectEntry("entry"), false);
  });
}

const tests = [
  testDefaultWorkspaceRoot,
  testConfigBeatsEnvAndArgs,
  testRcConfigBootstrapsBeforeWorkspaceExists,
  testSnakeCaseConfigKeys,
  testEnvBeatsArgsWhenConfigAbsent,
  testReqDirResolutionAndDetection,
  testReqDirEnvOverride,
  testWorkspacePathAndIgnoreRules
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`workspace-config-test: ${tests.length} PASS`);
