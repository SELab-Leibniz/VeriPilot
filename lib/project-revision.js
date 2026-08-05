#!/usr/bin/env node
// project-revision.js - stable digest for project inputs, excluding generated state.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const workspaceConfig = require("./workspace-config.js");

const GENERATED_AT_ANY_DEPTH = new Set([
  "node_modules",
  "oh_modules",
  ".git",
  ".venv",
  ".uv-cache",
  ".veripilot-deveco"
]);
const GENERATED_AT_PROJECT_ROOT = new Set(workspaceConfig.IGNORE_PROJECT_ENTRIES);
const EXCLUDED_FILES = new Set([".veripilot.lock"]);
const COLOCATED_REQUEST_ENTRIES = new Set([
  "README.md",
  "IR.md",
  "SR.md",
  "PilotPlan.md",
  "kit-map.md",
  "PRD.md",
  "prd-status.md",
  "qa-report.md",
  "assumptions.md",
  "ir-state.json",
  "state.json",
  "pilot-state.json",
  "relations.json"
]);

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isModuleBuildDirectory(parent, name) {
  if (name !== "build") return false;
  try {
    if (!fs.statSync(path.join(parent, "src")).isDirectory()) return false;
  } catch { return false; }
  return ["build-profile.json5", "hvigorfile.ts", "hvigorfile.js", "oh-package.json5"]
    .some(marker => fs.existsSync(path.join(parent, marker)));
}

function isGeneratedDirectory(root, parent, name) {
  if (GENERATED_AT_ANY_DEPTH.has(name)) return true;
  if (parent === root && GENERATED_AT_PROJECT_ROOT.has(name)) return true;
  return isModuleBuildDirectory(parent, name);
}

function projectSourceRevision(project, options = {}) {
  const root = fs.realpathSync(path.resolve(project));
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error(`project must be a regular directory: ${project}`);
  let requestIsProject = false;
  if (options.requestDir) {
    try { requestIsProject = fs.realpathSync(path.resolve(options.requestDir)) === root; }
    catch { requestIsProject = false; }
  }
  const files = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (EXCLUDED_FILES.has(entry.name)) continue;
      if (requestIsProject && dir === root && COLOCATED_REQUEST_ENTRIES.has(entry.name)) continue;
      if (entry.isDirectory() && isGeneratedDirectory(root, dir, entry.name)) continue;
      if (entry.isSymbolicLink()) throw new Error(`project source contains unsupported symlink: ${path.join(dir, entry.name)}`);
      if (entry.isDirectory()) {
        const child = path.join(dir, entry.name);
        let real;
        try { real = fs.realpathSync(child); } catch { continue; }
        if (isInside(root, real)) stack.push(real);
        continue;
      }
      if (!entry.isFile()) continue;
      const file = path.join(dir, entry.name);
      let real;
      try { real = fs.realpathSync(file); } catch { continue; }
      if (!isInside(root, real)) continue;
      files.push({
        path: path.relative(root, real).split(path.sep).join("/"),
        sha256: crypto.createHash("sha256").update(fs.readFileSync(real)).digest("hex")
      });
    }
  }
  files.sort((left, right) => compareCodeUnits(left.path, right.path));
  const digest = crypto.createHash("sha256");
  for (const file of files) digest.update(file.path).update("\0").update(file.sha256).update("\n");
  return {
    algorithm: "sha256-path-content-v1",
    hash: digest.digest("hex"),
    file_count: files.length
  };
}

module.exports = { projectSourceRevision };
