#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const verikit = require("../lib/verikit-command.js");

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function writePlugin(root, { key = "verikit@verikit-local", scope = "user", projectPath = null } = {}) {
  const installPath = path.join(root, "cache", "verikit-local", "verikit", "0.0.8");
  fs.mkdirSync(path.join(installPath, "dist"), { recursive: true });
  fs.writeFileSync(path.join(installPath, "dist", "verikit-cli.js"), "#!/usr/bin/env node\n");
  writeJson(path.join(installPath, "package.json"), { version: "0.0.8" });
  const entry = {
    scope,
    installPath,
    version: "0.0.8",
    installedAt: "2026-06-29T00:00:00.000Z"
  };
  if (projectPath) entry.projectPath = projectPath;
  writeJson(path.join(root, "installed_plugins.json"), {
    version: 2,
    plugins: { [key]: [entry] }
  });
  return installPath;
}

function fakeRoot() {
  const parent = tempDir("vp-verikit-parent");
  const root = path.join(parent, "VeriPilot");
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  return root;
}

function writeSiblingVeriKit(root) {
  const installPath = path.resolve(root, "..", "VeriKit");
  fs.mkdirSync(path.join(installPath, "dist"), { recursive: true });
  fs.writeFileSync(path.join(installPath, "dist", "verikit-cli.js"), "#!/usr/bin/env node\n");
  writeJson(path.join(installPath, "package.json"), { version: "0.0.7" });
  return installPath;
}

function testUserScopePluginResolvesCli() {
  const home = tempDir("vp-claude-home");
  const project = tempDir("vp-project");
  const installPath = writePlugin(path.join(home, ".claude", "plugins"), { scope: "user" });
  const resolved = verikit.resolveVeriKit({
    root: fakeRoot(),
    env: { CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CLAUDE_PROJECT_DIR: project, PATH: "" },
    cwd: project,
    skipPath: true
  });
  assert.strictEqual(resolved.kind, "node-script");
  assert.strictEqual(resolved.path, path.join(installPath, "dist", "verikit-cli.js"));
  assert.match(resolved.source, /Claude Code plugin/);
  assert.match(resolved.source, /user/);
}

function testLocalScopePluginMustMatchCurrentProject() {
  const home = tempDir("vp-claude-local-home");
  const project = tempDir("vp-local-project");
  const otherProject = tempDir("vp-other-project");
  const pluginsRoot = path.join(home, ".claude", "plugins");
  const installPath = writePlugin(pluginsRoot, { scope: "local", projectPath: project });
  const matched = verikit.resolveVeriKit({
    root: fakeRoot(),
    env: { CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CLAUDE_PROJECT_DIR: project, PATH: "" },
    cwd: project,
    skipPath: true
  });
  assert.strictEqual(matched.path, path.join(installPath, "dist", "verikit-cli.js"));

  const skipped = verikit.resolveVeriKit({
    root: fakeRoot(),
    env: { CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CLAUDE_PROJECT_DIR: otherProject, PATH: "" },
    cwd: otherProject,
    skipPath: true
  });
  assert.strictEqual(skipped, null);
}

function testInstalledPluginIsPreferredOverSiblingCheckout() {
  const home = tempDir("vp-claude-prefer-home");
  const project = tempDir("vp-prefer-project");
  const root = fakeRoot();
  writeSiblingVeriKit(root);
  const installPath = writePlugin(path.join(home, ".claude", "plugins"), { scope: "user" });

  const resolved = verikit.resolveVeriKit({
    root,
    env: { CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CLAUDE_PROJECT_DIR: project, PATH: "" },
    cwd: project,
    skipPath: true
  });

  assert.strictEqual(resolved.path, path.join(installPath, "dist", "verikit-cli.js"));
  assert.match(resolved.source, /Claude Code plugin/);
  assert.strictEqual(resolved.plugin.scope, "user");
}

const tests = [
  testUserScopePluginResolvesCli,
  testLocalScopePluginMustMatchCurrentProject,
  testInstalledPluginIsPreferredOverSiblingCheckout
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`verikit-command-test: ${tests.length} PASS`);
