#!/usr/bin/env node
// Resolve and run an external VeriKit CLI without making VeriPilot vendor VeriKit.
// Resolution order:
//   1. VERIKIT_CLI env var
//   2. installed Claude Code verikit plugin in user/current-project scope
//   3. sibling checkout: ../VeriKit/dist/verikit-cli.js
//   4. verikit on PATH
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);

const HELP = `verikit-command.js - run the external VeriKit CLI
  node lib/verikit-command.js route --task "<task>" --top 10 --compose --deep --refs 5
  node lib/verikit-command.js --resolve
  node lib/verikit-command.js --doctor

VeriPilot does not install VeriKit. Install VeriKit independently, set
VERIKIT_CLI to a verikit executable or verikit-cli.js, install the Claude Code
VeriKit plugin, or keep a sibling ../VeriKit checkout during local development.`;

function existsFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function existsCommand(cmd, options = {}) {
  if (options.skipPath) return false;
  const value = String(cmd || "");
  if (!value) return false;
  const env = options.env || process.env;

  // `command -v` is a POSIX shell builtin. Invoking it through `shell: true`
  // would make an environment-provided command name executable shell input.
  // Resolve PATH entries directly instead, preserving support for a bare
  // `VERIKIT_CLI=verikit` without interpreting metacharacters.
  if (process.platform !== "win32") {
    if (value.includes("/") || value.includes("\0")) return false;
    const searchPath = String(env.PATH || "");
    const cwd = path.resolve(options.cwd || process.cwd());
    for (const entry of searchPath.split(path.delimiter)) {
      // Empty and relative PATH entries are interpreted from the lookup cwd,
      // matching normal process-execution semantics.
      const dir = entry ? (path.isAbsolute(entry) ? entry : path.resolve(cwd, entry)) : cwd;
      const candidate = path.join(dir, value);
      try {
        if (fs.statSync(candidate).isFile()) {
          fs.accessSync(candidate, fs.constants.X_OK);
          return true;
        }
      } catch {
        // Continue searching the remaining PATH entries.
      }
    }
    return false;
  }

  const result = spawnSync("where.exe", [value], {
    encoding: "utf8",
    stdio: "ignore",
    shell: false,
    env
  });
  return result.status === 0;
}

function candidateFromEnv(options = {}) {
  const env = options.env || process.env;
  const raw = env.VERIKIT_CLI;
  if (!raw) return null;
  const resolved = path.resolve(options.cwd || process.cwd(), raw);
  if (existsFile(resolved)) {
    return { kind: resolved.endsWith(".js") ? "node-script" : "executable", path: resolved, source: "VERIKIT_CLI" };
  }
  return { kind: "command", path: raw, source: "VERIKIT_CLI" };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch { return null; }
}

function samePath(a, b) {
  if (!a || !b) return false;
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function claudeConfigDir(options = {}) {
  const env = options.env || process.env;
  if (env.CLAUDE_CONFIG_DIR) return path.resolve(env.CLAUDE_CONFIG_DIR);
  if (env.CLAUDE_HOME) return path.resolve(env.CLAUDE_HOME);
  return path.join(options.homedir || os.homedir(), ".claude");
}

function currentClaudeProject(options = {}) {
  const env = options.env || process.env;
  const raw = options.claudeProjectRoot || env.CLAUDE_PROJECT_DIR || options.cwd || process.cwd();
  return path.resolve(raw);
}

function pluginCliPath(installPath) {
  if (!installPath) return null;
  const pkg = readJson(path.join(installPath, "package.json"));
  const bin = pkg && pkg.bin && (typeof pkg.bin === "string" ? pkg.bin : pkg.bin.verikit);
  const candidates = [
    bin ? path.resolve(installPath, bin) : null,
    path.resolve(installPath, "dist", "verikit-cli.js")
  ].filter(Boolean);
  return candidates.find(existsFile) || null;
}

function claudePluginCandidates(options = {}) {
  const pluginsFile = path.join(claudeConfigDir(options), "plugins", "installed_plugins.json");
  const installed = readJson(pluginsFile);
  const plugins = installed && installed.plugins && typeof installed.plugins === "object" ? installed.plugins : {};
  const project = currentClaudeProject(options);
  const out = [];

  for (const [key, entries] of Object.entries(plugins)) {
    if (!/^verikit(@|$)/i.test(key)) continue;
    for (const entry of Array.isArray(entries) ? entries : []) {
      const scope = String(entry.scope || "user").toLowerCase();
      if (scope === "local" && !samePath(entry.projectPath, project)) continue;
      const cli = pluginCliPath(entry.installPath);
      if (!cli) continue;
      out.push({
        kind: "node-script",
        path: cli,
        source: `Claude Code plugin (${scope} scope)`,
        plugin: {
          key,
          scope,
          projectPath: entry.projectPath || null,
          installPath: entry.installPath || null,
          version: entry.version || null
        }
      });
    }
  }

  out.sort((a, b) => {
    const score = c => c.plugin.scope === "local" ? 0 : 1;
    return score(a) - score(b);
  });
  return out;
}

function resolveVeriKit(options = {}) {
  const rootDir = path.resolve(options.root || root);
  const candidates = [];
  const envCandidate = candidateFromEnv(options);
  if (envCandidate) candidates.push(envCandidate);
  candidates.push(...claudePluginCandidates(options));
  candidates.push({
    kind: "node-script",
    path: path.resolve(rootDir, "..", "VeriKit", "dist", "verikit-cli.js"),
    source: "sibling ../VeriKit"
  });
  candidates.push({ kind: "command", path: "verikit", source: "PATH" });

  for (const c of candidates) {
    if (c.kind === "node-script" && existsFile(c.path)) return c;
    if (c.kind === "executable" && existsFile(c.path)) return c;
    if (c.kind === "command" && existsCommand(c.path, options)) return c;
  }
  return null;
}
function packageVersionNear(file) {
  if (!file) return null;
  let dir = existsFile(file) ? path.dirname(file) : root;
  for (let i = 0; i < 5; i++) {
    const pkg = path.join(dir, "package.json");
    if (existsFile(pkg)) {
      try { return JSON.parse(fs.readFileSync(pkg, "utf8")).version || null; }
      catch { return null; }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
function commandVersion(resolved) {
  if (!resolved) return null;
  const local = resolved.kind === "node-script" || resolved.kind === "executable"
    ? packageVersionNear(resolved.path)
    : null;
  if (local) return local;
  const command = resolved.kind === "node-script" ? process.execPath : resolved.path;
  const commandArgs = resolved.kind === "node-script" ? [resolved.path, "--version"] : ["--version"];
  const r = spawnSync(command, commandArgs, { encoding: "utf8", shell: false, timeout: 3000 });
  if (r.status === 0) return `${r.stdout || r.stderr || ""}`.trim().split(/\r?\n/)[0] || null;
  return null;
}

function main(argv = args) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    process.exit(0);
  }

  const resolved = resolveVeriKit();
  if (argv.includes("--resolve")) {
    if (!resolved) {
      console.error("VeriKit CLI not found. Install VeriKit independently, install the VeriKit Claude plugin, or set VERIKIT_CLI.");
      process.exit(1);
    }
    console.log(`${resolved.source}: ${resolved.path}`);
    process.exit(0);
  }

  if (argv.includes("--doctor")) {
    const out = {
      schema_version: "veripilot.adapter_doctor.v1",
      status: resolved ? "available" : "missing",
      adapter_version: null,
      tools: resolved ? [{
        name: "VeriKit CLI",
        path: resolved.path,
        version: commandVersion(resolved),
        status: "available",
        source: resolved.source,
        plugin: resolved.plugin || null
      }] : [],
      errors: resolved ? [] : ["VeriKit CLI not found. Install the VeriKit Claude plugin, install VeriKit independently, or set VERIKIT_CLI."],
      warnings: []
    };
    console.log(JSON.stringify(out, null, 2));
    process.exit(resolved ? 0 : 1);
  }

  if (!resolved) {
    console.error("VeriKit CLI not found.");
    console.error("Install the VeriKit Claude plugin, keep ../VeriKit next to this repo, or set VERIKIT_CLI.");
    process.exit(127);
  }

  const command = resolved.kind === "node-script" ? process.execPath : resolved.path;
  const commandArgs = resolved.kind === "node-script" ? [resolved.path, ...argv] : argv;
  const result = spawnSync(command, commandArgs, { stdio: "inherit", shell: false });
  if (result.error) {
    console.error(`failed to run VeriKit CLI (${resolved.source}): ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status == null ? 1 : result.status);
}

module.exports = {
  resolveVeriKit,
  claudePluginCandidates
};

if (require.main === module) main();
