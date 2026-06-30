#!/usr/bin/env node
// workspace-config.js - shared VeriPilot project/workspace path resolver.
const fs = require("fs");
const path = require("path");

const WORKSPACE_DIR_NAME = "VeriPilotWorkspace";
const PRIMARY_CONFIG_NAME = "veripilot-config.json";
const BOOTSTRAP_CONFIG_NAME = ".veripilotrc.json";
const IGNORE_PROJECT_ENTRIES = new Set([
  WORKSPACE_DIR_NAME,
  ".git",
  ".claude",
  ".idea",
  ".hvigor",
  ".venv",
  ".uv-cache",
  "oh_modules",
  "build",
  "artifacts"
]);

function clean(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function firstString(...values) {
  for (const value of values) {
    const found = clean(value);
    if (found) return found;
  }
  return null;
}

function resolveAgainst(root, value) {
  const raw = clean(value);
  if (!raw) return null;
  return path.resolve(path.isAbsolute(raw) ? raw : path.join(root, raw));
}

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function resolveClaudeProjectRoot(options = {}) {
  return path.resolve(firstString(
    options.claudeProjectRoot,
    process.env.CLAUDE_PROJECT_DIR,
    options.projectDir,
    options.cwd,
    process.cwd()
  ));
}

function readProjectConfig(projectRoot) {
  const root = path.resolve(projectRoot);
  const primary = readJsonIfExists(path.join(root, WORKSPACE_DIR_NAME, PRIMARY_CONFIG_NAME));
  const bootstrap = readJsonIfExists(path.join(root, BOOTSTRAP_CONFIG_NAME));
  return primary || bootstrap || {};
}

function configuredPath(projectRoot, ...fields) {
  const cfg = readProjectConfig(projectRoot);
  for (const field of fields) {
    if (cfg && Object.prototype.hasOwnProperty.call(cfg, field)) {
      return resolveAgainst(projectRoot, cfg[field]);
    }
  }
  return null;
}

function resolveWorkspaceRoot(options = {}) {
  const projectRoot = resolveClaudeProjectRoot(options);
  return configuredPath(projectRoot, "workspaceRoot", "workspace_root", "workspace")
    || resolveAgainst(projectRoot, process.env.VERIPILOT_WORKSPACE_ROOT)
    || resolveAgainst(projectRoot, options.workspace || options.workspaceRoot)
    || path.join(projectRoot, WORKSPACE_DIR_NAME);
}

function resolveProjectRoot(options = {}) {
  const projectRoot = resolveClaudeProjectRoot(options);
  return configuredPath(projectRoot, "projectRoot", "project_root", "project")
    || resolveAgainst(projectRoot, process.env.VERIPILOT_PROJECT_ROOT)
    || resolveAgainst(projectRoot, options.project || options.projectRoot)
    || projectRoot;
}

function resolveReqDir(reqIdOrDir, options = {}) {
  const projectRoot = resolveClaudeProjectRoot(options);
  const envReq = resolveAgainst(projectRoot, process.env.VERIPILOT_REQ_DIR);
  if (envReq) return envReq;
  const raw = clean(reqIdOrDir || options.reqDir);
  if (!raw) return resolveWorkspaceRoot(options);
  if (path.isAbsolute(raw) || /[\\/]/.test(raw)) {
    return path.resolve(path.isAbsolute(raw) ? raw : path.join(projectRoot, raw));
  }
  return path.join(resolveWorkspaceRoot(options), raw);
}

function workspaceForReq(reqDir, options = {}) {
  if (!reqDir) return resolveWorkspaceRoot(options);
  return path.dirname(path.resolve(reqDir));
}

function looksLikeReqDir(target) {
  if (!target) return false;
  const resolved = path.resolve(target);
  const parent = path.basename(path.dirname(resolved));
  const name = path.basename(resolved);
  if (parent === WORKSPACE_DIR_NAME && name !== WORKSPACE_DIR_NAME) return true;
  const markers = ["IR.md", "PilotPlan.md", "PRD.md", "pilot-state.json", "state.json"];
  return markers.some(marker => fs.existsSync(path.join(resolved, marker)));
}

function isPathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

function isWorkspacePath(candidate, options = {}) {
  return isPathInside(resolveWorkspaceRoot(options), candidate);
}

function shouldIgnoreProjectEntry(name) {
  if (!name) return false;
  return IGNORE_PROJECT_ENTRIES.has(name) || String(name).startsWith(".");
}

module.exports = {
  WORKSPACE_DIR_NAME,
  PRIMARY_CONFIG_NAME,
  BOOTSTRAP_CONFIG_NAME,
  IGNORE_PROJECT_ENTRIES,
  resolveClaudeProjectRoot,
  resolveWorkspaceRoot,
  resolveProjectRoot,
  resolveReqDir,
  workspaceForReq,
  looksLikeReqDir,
  isWorkspacePath,
  shouldIgnoreProjectEntry
};
