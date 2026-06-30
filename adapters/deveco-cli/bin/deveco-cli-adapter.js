#!/usr/bin/env node
// DevEco CLI adapter for VeriPilot.
// DevEco CLI owns create/build/run/device/emulator/log/docs. This wrapper only
// normalizes discovery, command results, and hdc-backed UI evidence.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ADAPTER_VERSION = "0.1.0";
const DEFAULT_WINDOWS_CLI_HOME = "C:/Program Files/Huawei/command-line-tools";
const DEFAULT_WINDOWS_STUDIO_HOME = "C:/Program Files/Huawei/DevEco Studio";
const DEFAULT_WINDOWS_STUDIO_SDK_HOME = "C:/Program Files/Huawei/DevEco Studio/sdk";
const VERIPILOT_ROOT = path.resolve(__dirname, "..", "..", "..");

function arg(rest, name, fallback = "") {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] ? rest[i + 1] : fallback;
}
function ensureDir(dir) {
  if (dir) fs.mkdirSync(dir, { recursive: true });
}
function existsFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}
function existsDir(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}
function uniq(items) {
  return [...new Set(items.filter(Boolean))];
}
function envFor(options = {}) {
  return { ...process.env, ...(options.env || {}) };
}
function platformFor(options = {}) {
  return options.platform || process.platform;
}
function splitPathList(raw) {
  return String(raw || "").split(path.delimiter).map(s => s.trim()).filter(Boolean);
}
function resolveRepoPath(raw) {
  const value = String(raw || "");
  return path.isAbsolute(value) ? value : path.resolve(VERIPILOT_ROOT, value);
}
function pathExt(file) {
  return path.extname(String(file || "")).toLowerCase();
}
function normalizeWindowsShim(file, options = {}) {
  if (!file) return null;
  const full = path.resolve(file);
  if (platformFor(options) !== "win32") return existsFile(full) ? full : null;
  if (/\.(cmd|bat|exe)$/i.test(full)) return existsFile(full) ? full : null;
  for (const suffix of [".cmd", ".exe", ".bat"]) {
    const withSuffix = full + suffix;
    if (existsFile(withSuffix)) return withSuffix;
  }
  return existsFile(full) ? full : null;
}
function normalizeCliCandidate(file, options = {}) {
  if (!file) return null;
  const full = path.resolve(file);
  if (existsDir(full)) {
    const nested = firstExisting([
      path.join(full, "devecocli.cmd"),
      path.join(full, "devecocli.exe"),
      path.join(full, "cli.js"),
      path.join(full, "dist", "cli.js"),
      path.join(full, "bin", "devecocli.js")
    ]);
    return nested || null;
  }
  if (/\.js$/i.test(full)) return existsFile(full) ? full : null;
  return normalizeWindowsShim(full, options);
}
function whereAll(command, options = {}) {
  const platform = platformFor(options);
  const probe = platform === "win32" ? "where.exe" : "command";
  const args = platform === "win32" ? [command] : ["-v", command];
  const r = spawnSync(probe, args, { encoding: "utf8", shell: platform !== "win32", env: envFor(options) });
  if (r.status !== 0) return [];
  return String(r.stdout || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}
function resolveDevEcoCli(options = {}) {
  const env = envFor(options);
  const platform = platformFor(options);
  const envCli = env.DEVECOCLI || env.DEVECO_CLI || env.DEVECO_CLI_PATH;
  const appData = env.APPDATA ? path.join(env.APPDATA, "npm") : "";
  const appDataPackage = appData ? path.join(appData, "node_modules", "@deveco", "deveco-cli") : "";
  const candidates = platform === "win32"
    ? [
        envCli,
        ...whereAll("devecocli.cmd", options),
        appData ? path.join(appData, "devecocli.cmd") : null,
        appDataPackage ? path.join(appDataPackage, "dist", "cli.js") : null,
        appDataPackage ? path.join(appDataPackage, "bin", "devecocli.js") : null,
        ...whereAll("devecocli", options)
      ]
    : [envCli, ...whereAll("devecocli", options)];
  for (const candidate of uniq(candidates)) {
    const normalized = normalizeCliCandidate(candidate, options);
    if (normalized) return normalized;
  }
  return null;
}
function firstExisting(paths, kind = "file") {
  for (const raw of paths.filter(Boolean)) {
    const full = path.resolve(raw);
    if (kind === "dir" ? existsDir(full) : existsFile(full)) return full;
  }
  return null;
}
function defaultCliHomes(options = {}) {
  return platformFor(options) === "win32" ? [DEFAULT_WINDOWS_CLI_HOME] : [];
}
function resolveCliHome(options = {}) {
  const env = envFor(options);
  for (const raw of [
    env.HARMONY_CLI_HOME,
    env.HARMONY_COMMAND_LINE_TOOLS,
    env.DEVECO_COMMAND_LINE_TOOLS,
    ...splitPathList(env.VERIPILOT_DEVECO_CLI_HOME_PATHS),
    ...defaultCliHomes(options)
  ].filter(Boolean)) {
    const root = path.resolve(raw);
    if (existsFile(path.join(root, "version.txt"))) return root;
  }
  return null;
}
function defaultStudioHomes(options = {}) {
  const env = envFor(options);
  const home = env.HOME || env.USERPROFILE || "";
  const platform = platformFor(options);
  if (platform === "win32") return [DEFAULT_WINDOWS_STUDIO_HOME];
  if (platform === "darwin") {
    return [
      "/Applications/DevEco-Studio.app",
      "/Applications/DevEco Studio.app",
      home ? path.join(home, "Applications", "DevEco-Studio.app") : null,
      home ? path.join(home, "Applications", "DevEco Studio.app") : null
    ].filter(Boolean);
  }
  return [
    "/opt/Huawei/DevEco Studio",
    "/opt/huawei/deveco-studio",
    "/usr/local/Huawei/DevEco Studio"
  ];
}
function normalizeStudioHomeCandidate(raw, options = {}) {
  if (!raw) return null;
  const full = path.resolve(raw);
  if (platformFor(options) === "darwin" && /\.app$/i.test(path.basename(full))) {
    const contents = path.join(full, "Contents");
    return existsDir(contents) ? contents : full;
  }
  return full;
}
function resolveStudioHome(options = {}) {
  const env = envFor(options);
  for (const raw of [
    env.DEVECO_STUDIO_HOME,
    env.DEVECO_HOME,
    ...splitPathList(env.VERIPILOT_DEVECO_STUDIO_PATHS),
    ...defaultStudioHomes(options)
  ].filter(Boolean)) {
    const root = normalizeStudioHomeCandidate(raw, options);
    if (existsDir(root)) return root;
  }
  return null;
}
function defaultSdkHomes(options = {}) {
  const env = envFor(options);
  const home = env.HOME || env.USERPROFILE || "";
  const platform = platformFor(options);
  if (platform === "win32") return [DEFAULT_WINDOWS_STUDIO_SDK_HOME];
  if (platform === "darwin") {
    return [
      "/Applications/DevEco-Studio.app/Contents/sdk",
      "/Applications/DevEco Studio.app/Contents/sdk",
      home ? path.join(home, "Applications", "DevEco-Studio.app", "Contents", "sdk") : null,
      home ? path.join(home, "Applications", "DevEco Studio.app", "Contents", "sdk") : null
    ].filter(Boolean);
  }
  return [
    "/opt/Huawei/DevEco Studio/sdk",
    "/opt/huawei/deveco-studio/sdk",
    "/usr/local/Huawei/DevEco Studio/sdk"
  ];
}
function resolveSdkHome(cliHome, studioHome, options = {}) {
  const env = envFor(options);
  const studioIsMacApp = studioHome && /\.app$/i.test(path.basename(studioHome));
  for (const raw of [
    env.DEVECO_SDK_HOME,
    env.HARMONY_SDK_HOME,
    cliHome ? path.join(cliHome, "sdk") : null,
    studioIsMacApp ? path.join(studioHome, "Contents", "sdk") : null,
    studioHome ? path.join(studioHome, "sdk") : null,
    ...defaultSdkHomes(options)
  ].filter(Boolean)) {
    const root = path.resolve(raw);
    if (existsDir(root)) return root;
  }
  return null;
}
function parseVersionTxt(file) {
  const out = {};
  if (!existsFile(file)) return out;
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const firstVersion = text.match(/Version:\s*([^\r\n]+)/i);
  if (firstVersion) out.command_line_tools = firstVersion[1].trim();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([^:#]+?)\s*:\s*(.+?)\s*$/);
    if (!m) continue;
    out[m[1].trim().replace(/\s+/g, "_").toLowerCase()] = m[2].trim();
  }
  const api = text.match(/apiVersion\s*:\s*(\d+)/i);
  if (api) out.api_version = Number(api[1]);
  return out;
}
function findRecursive(root, names, limit = 20000) {
  const want = new Set(names.map(n => n.toLowerCase()));
  const stack = [root];
  let scanned = 0;
  while (stack.length && scanned < limit) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      scanned += 1;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && want.has(entry.name.toLowerCase())) return full;
      if (entry.isDirectory() && !["node_modules", "oh_modules", ".git", "build"].includes(entry.name)) stack.push(full);
    }
  }
  return null;
}
function isWindowsBatch(command) {
  return process.platform === "win32" && /\.(bat|cmd)$/i.test(String(command || ""));
}
function quoteWindowsShellArg(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}
function runCapture(command, args, options = {}) {
  const started = Date.now();
  const env = { ...process.env, ...(options.env || {}) };
  const cwd = options.cwd || process.cwd();
  const timeout = options.timeoutMs || 120000;
  const execCommand = /\.js$/i.test(String(command || "")) ? process.execPath : command;
  const execArgs = /\.js$/i.test(String(command || "")) ? [command, ...args] : args;
  const r = isWindowsBatch(command)
    ? spawnSync([quoteWindowsShellArg(command), ...args.map(quoteWindowsShellArg)].join(" "), {
        cwd,
        encoding: "utf8",
        shell: true,
        timeout,
        env
      })
    : spawnSync(execCommand, execArgs, {
        cwd,
        encoding: "utf8",
        shell: false,
        timeout,
        env
      });
  return {
    status: r.status == null ? 1 : r.status,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    error: r.error ? r.error.message : null,
    duration_ms: Date.now() - started
  };
}
function runDeveco(d, args, options = {}) {
  if (!d.devecocli) {
    return { status: 127, stdout: "", stderr: "", error: "devecocli not found", duration_ms: 0 };
  }
  return runCapture(d.devecocli, args, {
    cwd: options.cwd,
    timeoutMs: options.timeoutMs || 300000,
    env: options.env
  });
}
function toolVersion(command, args, options = {}) {
  if (!command) return null;
  const r = runCapture(command, args, { timeoutMs: 15000, env: envFor(options) });
  if (r.status !== 0) return null;
  return String(r.stdout || "").trim().split(/\r?\n/)[0] || null;
}
function detectDevEcoSurface(devecocli, options = {}) {
  if (!devecocli) return { commands: [], raw: "", status: "missing" };
  const r = runCapture(devecocli, ["--help"], { timeoutMs: 15000, env: envFor(options) });
  const raw = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
  if (r.status !== 0) return { commands: [], raw, status: "unknown" };
  const commands = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s{2}([a-z][a-z0-9-]*)\b/i);
    if (m && !["options", "commands"].includes(m[1].toLowerCase())) commands.push(m[1]);
  }
  return { commands: uniq(commands), raw, status: "available" };
}
function detectMcpCheck(devecocli, options = {}) {
  if (!devecocli) return { name: "deveco-mcp.check", status: "missing", raw: "devecocli not found" };
  const r = runCapture(devecocli, ["serve", "--help"], { timeoutMs: 15000, env: envFor(options) });
  const text = `${r.stdout || ""}\n${r.stderr || ""}`;
  if (r.status === 0 && /mcp/i.test(text)) {
    return {
      name: "deveco-mcp.check",
      path: devecocli,
      status: "available",
      raw: "devecocli serve mcp is present; inspect MCP tools/list at runtime for the exact tool surface"
    };
  }
  return {
    name: "deveco-mcp.check",
    path: devecocli,
    status: "unknown",
    raw: text.trim() || r.error || "serve help did not confirm mcp"
  };
}
function detect(options = {}) {
  const platform = platformFor(options);
  const devecocli = resolveDevEcoCli(options);
  const cliHome = resolveCliHome(options);
  const studioHome = resolveStudioHome(options);
  const sdk = resolveSdkHome(cliHome, studioHome, options);
  const versions = cliHome ? parseVersionTxt(path.join(cliHome, "version.txt")) : {};
  const hdc = sdk ? firstExisting([
    path.join(sdk, "default", "openharmony", "toolchains", platform === "win32" ? "hdc.exe" : "hdc"),
    findRecursive(sdk, [platform === "win32" ? "hdc.exe" : "hdc"])
  ]) : null;
  const hilog = sdk ? firstExisting([
    path.join(sdk, "default", "hms", "toolchains", platform === "win32" ? "hilogtool.exe" : "hilog"),
    findRecursive(sdk, ["hilogtool.exe", "hilog"])
  ]) : null;
  const emulator = firstExisting([
    cliHome ? path.join(cliHome, "bin", platform === "win32" ? "Emulator.bat" : "Emulator") : null,
    cliHome ? path.join(cliHome, "emulator", platform === "win32" ? "Emulator.exe" : "Emulator") : null,
    studioHome ? path.join(studioHome, "tools", "emulator", platform === "win32" ? "Emulator.exe" : "Emulator") : null
  ]);
  const tools = [];
  const devecoSurface = detectDevEcoSurface(devecocli, options);
  if (devecocli) tools.push({
    name: "devecocli",
    path: devecocli,
    version: toolVersion(devecocli, ["--version"], options) || undefined,
    status: "available",
    commands: devecoSurface.commands
  });
  if (cliHome) tools.push({ name: "command-line-tools", path: path.join(cliHome, "version.txt"), version: versions.command_line_tools, api_version: versions.api_version, status: "available" });
  if (studioHome) tools.push({ name: "DevEco Studio", path: studioHome, status: "available" });
  if (sdk) tools.push({ name: "HarmonyOS SDK", path: sdk, status: "available", api_version: versions.api_version });
  if (hdc) tools.push({ name: "hdc", path: hdc, status: "available" });
  if (emulator) tools.push({ name: "Emulator", path: emulator, status: "available" });
  if (hilog) tools.push({ name: "hilog", path: hilog, status: "available" });
  if (options.includeMcp) tools.push(detectMcpCheck(devecocli, options));
  return { devecocli, cliHome, studioHome, sdk, versions, hdc, hilog, emulator, tools, devecoSurface };
}
function doctorJson(options = {}) {
  const d = detect({ ...options, includeMcp: true });
  const hasDeveco = Boolean(d.devecocli);
  const hasHdc = Boolean(d.hdc);
  const known = new Set(d.devecoSurface.commands || []);
  const commandSurfaceUnknown = hasDeveco && known.size === 0;
  const hasCommand = (name) => commandSurfaceUnknown || known.has(name);
  const missingExpected = hasDeveco
    ? ["create", "build", "run", "device", "emulator", "log", "docs"].filter(name => !hasCommand(name))
    : [];
  return {
    schema_version: "veripilot.adapter_doctor.v1",
    status: hasDeveco ? "available" : hasHdc ? "partial" : "missing",
    adapter_version: ADAPTER_VERSION,
    tools: d.tools,
    cli_commands: d.devecoSurface.commands || [],
    capabilities: [
      "doctor",
      "preflight",
      ...(hasDeveco && hasCommand("create") ? ["create"] : []),
      ...(hasDeveco && hasCommand("build") ? ["build", "clean"] : []),
      ...(hasDeveco && hasCommand("run") ? ["run"] : []),
      ...(hasDeveco && hasCommand("device") ? ["device-list"] : []),
      ...(hasDeveco && hasCommand("emulator") ? ["emulator-list", "emulator-start", "emulator-stop"] : []),
      ...(hasDeveco && hasCommand("log") ? ["log"] : []),
      ...(hasDeveco && hasCommand("docs") ? ["docs-catalog", "docs-search", "docs-read"] : []),
      ...(hasHdc ? ["hdc-targets", "screenshot", "dump-layout", "click", "click-by-layout", "swipe", "input-text", "key-event", "unlock", "aa-start"] : [])
    ],
    warnings: [
      ...(!hasDeveco ? ["devecocli not found; install @deveco/deveco-cli or set DEVECOCLI to devecocli.cmd."] : []),
      ...(!hasHdc ? ["hdc not found; UI evidence commands are unavailable."] : []),
      ...(missingExpected.length ? [`devecocli command surface changed or is incomplete; missing expected commands: ${missingExpected.join(", ")}. Use VERIPILOT_DEVECO_*_ARGS overrides or update the adapter mapping.`] : []),
      ...(commandSurfaceUnknown ? ["Could not parse devecocli --help; adapter will attempt default command mappings and report precise failures."] : [])
    ],
    errors: hasDeveco || hasHdc ? [] : ["No DevEco CLI or hdc-capable HarmonyOS SDK found."]
  };
}
function print(obj, code = 0) {
  fs.writeSync(1, JSON.stringify(obj, null, 2) + "\n");
  process.exit(code);
}
function result(status, fields = {}) {
  const d = detect();
  return {
    schema_version: "veripilot.adapter_result.v1",
    status,
    tools: d.tools,
    artifacts: [],
    warnings: [],
    errors: [],
    ...fields
  };
}
function writeLog(artifacts, name, text) {
  ensureDir(artifacts);
  const file = path.resolve(artifacts || process.cwd(), name);
  fs.writeFileSync(file, text || "", "utf8");
  return file;
}
function commandLog(name, r) {
  return [
    `## ${name}`,
    `exit_code=${r.status}`,
    `duration_ms=${r.duration_ms}`,
    r.error ? `error=${r.error}` : "",
    "### stdout",
    r.stdout || "",
    "### stderr",
    r.stderr || ""
  ].filter(Boolean).join("\n");
}
function splitArgs(raw) {
  return String(raw || "").match(/(?:"[^"]*"|'[^']*'|\S)+/g)?.map(s => s.replace(/^["']|["']$/g, "")) || [];
}
function stripAnsi(text) {
  return String(text || "").replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
}
function classifyFailure(r) {
  const text = `${r.stdout || ""}\n${r.stderr || ""}\n${r.error || ""}`;
  if (/No active devices|screen is locked|Device not found|not connected|connect-key/i.test(text)) return "blocked";
  if (/not found|ENOENT|not recognized/i.test(text)) return "blocked";
  return "failed";
}
function scanFiles(root, extensions) {
  const out = [];
  const want = new Set(extensions.map(e => e.toLowerCase()));
  const stack = [root];
  let scanned = 0;
  while (stack.length && scanned < 20000) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      scanned += 1;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && want.has(pathExt(entry.name))) out.push(full);
      if (entry.isDirectory() && ![".git", "node_modules", "oh_modules"].includes(entry.name)) stack.push(full);
    }
  }
  return out;
}
function projectRequired(rest) {
  const project = resolveRepoPath(arg(rest, "--project"));
  if (!project || !existsDir(project)) {
    print(result("blocked", { errors: [`project directory not found: ${project}`] }), 2);
  }
  return project;
}
function cmdCreate(rest) {
  const projectArg = arg(rest, "--project");
  if (!projectArg) print(result("blocked", { errors: ["--project is required for create"] }), 2);
  const project = resolveRepoPath(projectArg);
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", path.join(path.dirname(project), ".veripilot-deveco")));
  const d = detect();
  if (!d.devecocli) print(result("blocked", { errors: ["devecocli not found."] }), 2);
  if (existsDir(project) && fs.readdirSync(project).some(name => name !== ".git")) {
    print(result("blocked", { errors: [`target project is not empty: ${project}`] }), 2);
  }
  ensureDir(path.dirname(project));
  const appName = process.env.VERIPILOT_APP_NAME || path.basename(project) || "VeriPilotApp";
  const bundleName = process.env.VERIPILOT_BUNDLE_NAME || `com.example.${appName.toLowerCase().replace(/[^a-z0-9]/g, "") || "veripilot"}`;
  const args = process.env.VERIPILOT_DEVECO_CREATE_ARGS
    ? splitArgs(process.env.VERIPILOT_DEVECO_CREATE_ARGS)
    : ["create", "--app-name", appName, "--project-path", project, "--bundle-name", bundleName, ...(process.env.VERIPILOT_API_LEVEL ? ["--api-level", process.env.VERIPILOT_API_LEVEL] : [])];
  const r = runDeveco(d, args, { cwd: path.dirname(project), timeoutMs: 300000 });
  const logFile = writeLog(artifacts, "create.log", commandLog(`devecocli ${args.join(" ")}`, r));
  print(result(r.status === 0 ? "ok" : classifyFailure(r), {
    artifacts: [{ type: "build_log", path: logFile }],
    errors: r.status === 0 ? [] : ["devecocli create failed."]
  }), r.status === 0 ? 0 : 1);
}
function cmdBuild(rest, clean = false) {
  const project = projectRequired(rest);
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", path.join(project, ".veripilot-deveco")));
  const d = detect();
  if (!d.devecocli) print(result("blocked", { errors: ["devecocli not found."] }), 2);
  const envName = clean ? "VERIPILOT_DEVECO_CLEAN_ARGS" : "VERIPILOT_DEVECO_BUILD_ARGS";
  const args = process.env[envName]
    ? splitArgs(process.env[envName])
    : clean ? ["build", "clean"] : ["build"];
  const r = runDeveco(d, args, { cwd: project, timeoutMs: Number(process.env.VERIPILOT_BUILD_TIMEOUT_MS || 600000) });
  const logFile = writeLog(artifacts, clean ? "clean.log" : "build.log", commandLog(`devecocli ${args.join(" ")}`, r));
  const artifactsOut = [{ type: "build_log", path: logFile }];
  if (r.status === 0 && !clean) {
    for (const hap of scanFiles(project, [".hap"])) artifactsOut.push({ type: "hap_artifact", path: hap, description: "HAP produced by devecocli build; debug builds may be unsigned and still installable by devecocli run." });
  }
  print(result(r.status === 0 ? "ok" : classifyFailure(r), {
    artifacts: artifactsOut,
    errors: r.status === 0 ? [] : [`devecocli ${clean ? "build clean" : "build"} failed.`]
  }), r.status === 0 ? 0 : 1);
}
function cmdRun(rest) {
  const project = projectRequired(rest);
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", path.join(project, ".veripilot-deveco")));
  const d = detect();
  if (!d.devecocli) print(result("blocked", { errors: ["devecocli not found."] }), 2);
  const args = process.env.VERIPILOT_DEVECO_RUN_ARGS
    ? splitArgs(process.env.VERIPILOT_DEVECO_RUN_ARGS)
    : ["run", ...(process.env.VERIPILOT_RUN_UNINSTALL === "0" ? [] : ["--uninstall"]), ...(process.env.VERIPILOT_DEVICE ? ["--device", process.env.VERIPILOT_DEVICE] : [])];
  const r = runDeveco(d, args, { cwd: project, timeoutMs: Number(process.env.VERIPILOT_RUN_TIMEOUT_MS || 600000) });
  const logFile = writeLog(artifacts, "run.log", commandLog(`devecocli ${args.join(" ")}`, r));
  const artifactsOut = [
    { type: "build_log", path: logFile },
    { type: "verify_output", path: logFile }
  ];
  if (r.status === 0) {
    for (const hap of scanFiles(project, [".hap"])) artifactsOut.push({ type: "hap_artifact", path: hap, description: "HAP observed after devecocli run." });
  }
  print(result(r.status === 0 ? "ok" : classifyFailure(r), {
    artifacts: artifactsOut,
    errors: r.status === 0 ? [] : ["devecocli run failed."]
  }), r.status === 0 ? 0 : 1);
}
function simpleDeveco(cmdName, defaultArgs, rest, artifactName = "") {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  if (cmdName === "emulator-list") {
    const emulatorState = emulatorPreflightState(d);
    const ok = emulatorState.emulators.status === "available";
    print(result(ok ? "ok" : "failed", {
      warnings: emulatorState.warnings,
      errors: ok ? [] : ["devecocli emulator list failed."],
      emulators: emulatorState.emulators.instances,
      emulator_probe: emulatorState.emulators
    }), ok ? 0 : 1);
  }
  if (!d.devecocli) print(result("blocked", { errors: ["devecocli not found."] }), 2);
  const r = runDeveco(d, defaultArgs, { timeoutMs: 120000 });
  const artifactsOut = [];
  if (artifactName) {
    const file = writeLog(artifacts, artifactName, commandLog(`devecocli ${defaultArgs.join(" ")}`, r));
    artifactsOut.push({ type: "verify_output", path: file });
  }
  const extra = {};
  if (cmdName === "device-list") extra.devices = stripAnsi(r.stdout).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (cmdName === "emulator-list") extra.emulators = stripAnsi(r.stdout).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  print(result(r.status === 0 ? "ok" : classifyFailure(r), {
    artifacts: artifactsOut,
    errors: r.status === 0 ? [] : [`devecocli ${defaultArgs.join(" ")} failed.`],
    ...extra
  }), r.status === 0 ? 0 : 1);
}
function cmdLog(rest) {
  const args = process.env.VERIPILOT_DEVECO_LOG_ARGS
    ? splitArgs(process.env.VERIPILOT_DEVECO_LOG_ARGS)
    : ["log", ...(process.env.VERIPILOT_DEVICE ? ["--device", process.env.VERIPILOT_DEVICE] : []), "--tail", process.env.VERIPILOT_LOG_TAIL || "200"];
  simpleDeveco("log", args, rest, "deveco-log.txt");
}
function cmdDocs(kind, rest) {
  let args;
  if (kind === "docs-catalog") args = ["docs", "catalog", "--format", "json"];
  else if (kind === "docs-search") {
    const query = process.env.VERIPILOT_DEVECO_DOCS_QUERY;
    if (!query) print(result("blocked", { errors: ["VERIPILOT_DEVECO_DOCS_QUERY is required for docs-search."] }), 2);
    args = ["docs", "search", ...splitArgs(query), "--format", "json", "--limit", process.env.VERIPILOT_DEVECO_DOCS_LIMIT || "10"];
    if (process.env.VERIPILOT_DEVECO_DOCS_CATALOG) args.push("--catalog", process.env.VERIPILOT_DEVECO_DOCS_CATALOG);
  } else {
    const id = process.env.VERIPILOT_DEVECO_DOC_ID;
    if (!id) print(result("blocked", { errors: ["VERIPILOT_DEVECO_DOC_ID is required for docs-read."] }), 2);
    args = ["docs", "read", id];
  }
  simpleDeveco(kind, args, rest, `${kind}.txt`);
}
function hdcArgs(base, device) {
  return device ? ["-t", device, ...base] : base;
}
function runHdc(d, baseArgs, options = {}) {
  if (!d.hdc) return { status: 127, stdout: "", stderr: "", error: "hdc not found", duration_ms: 0 };
  return runCapture(d.hdc, hdcArgs(baseArgs, process.env.VERIPILOT_DEVICE), {
    timeoutMs: options.timeoutMs || 30000,
    env: { MSYS_NO_PATHCONV: "1" }
  });
}
function runHdcRaw(d, args, options = {}) {
  if (!d.hdc) return { status: 127, stdout: "", stderr: "", error: "hdc not found", duration_ms: 0 };
  return runCapture(d.hdc, args, {
    timeoutMs: options.timeoutMs || 30000,
    env: { MSYS_NO_PATHCONV: "1" }
  });
}
function parseHdcTargets(stdout) {
  return stripAnsi(stdout)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^\[Empty\]$/i.test(line) && !/^List of devices/i.test(line));
}
function combinedOutput(r) {
  return stripAnsi(`${r ? r.stdout || "" : ""}\n${r ? r.stderr || "" : ""}`).trim();
}
function parseEmulatorInstances(raw) {
  const clean = stripAnsi(raw).trim();
  if (!clean) return [];
  try {
    const parsed = JSON.parse(clean);
    if (Array.isArray(parsed)) {
      return parsed.map(item => {
        if (!item || typeof item !== "object") return "";
        const name = item.name || item.Name || "";
        const runningValue = item.isRunning ?? item.IsRunning ?? item.status ?? item.Status;
        const isRunning = runningValue === true || String(runningValue || "").toLowerCase() === "true" || String(runningValue || "").toLowerCase() === "running";
        const status = runningValue === undefined ? "" : isRunning ? "running" : "stopped";
        const deviceType = item.deviceType || item.DeviceType || "";
        const osVersion = item["os.osVersion"] || item.osVersion || item.OsVersion || item.OSVersion || "";
        return [name, status, deviceType, osVersion].filter(Boolean).join("  ");
      }).filter(Boolean);
    }
  } catch {}
  return clean.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}
function runEmulatorTool(d, args, options = {}) {
  if (!d.emulator) {
    return { status: 127, stdout: "", stderr: "", error: "Emulator not found", duration_ms: 0 };
  }
  return runCapture(d.emulator, args, {
    timeoutMs: options.timeoutMs || 30000,
    env: { ...envFor(options), ...(d.sdk ? { DEVECO_SDK_HOME: d.sdk } : {}) }
  });
}
function emulatorPreflightState(d) {
  const warnings = [];
  const emulatorProbe = d.devecocli ? runDeveco(d, ["emulator", "list"], { timeoutMs: 30000 }) : null;
  if (emulatorProbe && emulatorProbe.status === 0) {
    return {
      emulators: {
        status: "available",
        source: "devecocli",
        instances: parseEmulatorInstances(emulatorProbe.stdout),
        raw: stripAnsi(emulatorProbe.stdout)
      },
      warnings
    };
  }

  const devecocliError = emulatorProbe
    ? combinedOutput(emulatorProbe) || emulatorProbe.error || "devecocli emulator list failed"
    : "devecocli not found";
  if (d.emulator) {
    const toolProbe = runEmulatorTool(d, ["-list", "-details"], { timeoutMs: 30000 });
    if (toolProbe.status === 0) {
      warnings.push(d.devecocli ? "devecocli emulator list failed; used Emulator binary fallback." : "devecocli not found; used Emulator binary fallback.");
      return {
        emulators: {
          status: "available",
          source: "emulator_tool",
          instances: parseEmulatorInstances(toolProbe.stdout),
          raw: stripAnsi(toolProbe.stdout),
          stderr: stripAnsi(toolProbe.stderr).trim() || undefined,
          devecocli_error: devecocliError
        },
        warnings
      };
    }
    return {
      emulators: {
        status: "failed",
        source: d.devecocli ? "devecocli" : "emulator_tool",
        instances: [],
        raw: devecocliError,
        error: emulatorProbe ? emulatorProbe.error || "devecocli emulator list failed" : "devecocli not found",
        fallback_error: combinedOutput(toolProbe) || toolProbe.error || "Emulator -list -details failed"
      },
      warnings
    };
  }
  return {
    emulators: !d.devecocli
      ? { status: "not_checked", instances: [], raw: "devecocli not found" }
      : { status: "failed", source: "devecocli", instances: [], raw: devecocliError, error: emulatorProbe && (emulatorProbe.error || "devecocli emulator list failed") },
    warnings
  };
}
function toolByName(tools, name) {
  return (tools || []).find(tool => String(tool.name || "").toLowerCase() === String(name || "").toLowerCase()) || null;
}
function toolchainStatus(d) {
  const devecocliTool = toolByName(d.tools, "devecocli");
  const cliTool = toolByName(d.tools, "command-line-tools");
  const sdkTool = toolByName(d.tools, "HarmonyOS SDK");
  const hdcTool = toolByName(d.tools, "hdc");
  const emulatorTool = toolByName(d.tools, "Emulator");
  const mcpTool = toolByName(d.tools, "deveco-mcp.check");
  return {
    devecocli: devecocliTool ? {
      status: "available",
      path: devecocliTool.path || d.devecocli,
      version: devecocliTool.version || null,
      commands: d.devecoSurface.commands || []
    } : { status: "missing", path: null, version: null, commands: [] },
    command_line_tools: cliTool ? {
      status: "available",
      path: cliTool.path || null,
      version: cliTool.version || null,
      api_version: cliTool.api_version ?? null
    } : { status: "missing", path: null, version: null, api_version: null },
    sdk: sdkTool ? {
      status: "available",
      path: sdkTool.path || d.sdk,
      api_version: sdkTool.api_version ?? null
    } : { status: "missing", path: null, api_version: null },
    hdc: hdcTool ? { status: "available", path: hdcTool.path || d.hdc } : { status: "missing", path: null },
    emulator_tool: emulatorTool ? { status: "available", path: emulatorTool.path || d.emulator } : { status: "missing", path: null },
    mcp_check: mcpTool ? { status: mcpTool.status || "unknown", path: mcpTool.path || null, raw: mcpTool.raw || null } : { status: "not_checked", path: null, raw: null }
  };
}
function projectSigningInfo(project) {
  const info = {
    debug: {
      required: false,
      status: "not_required",
      note: "Debug build/run can use unsigned HAP artifacts; release signing is separate."
    },
    release: {
      required: true,
      status: "not_checked",
      note: "Release or distribution builds require project signing material."
    },
    project: project || null
  };
  if (!project || !existsDir(project)) {
    info.release.status = "project_not_checked";
    return info;
  }
  const buildProfile = path.join(project, "build-profile.json5");
  const appScope = path.join(project, "AppScope", "app.json5");
  const hasHarmonyProjectMarker = existsFile(buildProfile) || existsFile(appScope) || scanFiles(project, [".hap"]).length > 0;
  if (!hasHarmonyProjectMarker) {
    info.release.status = "project_not_harmony";
    info.release.note = "No HarmonyOS project markers were found at the supplied path.";
    return info;
  }
  if (!existsFile(buildProfile)) {
    info.release.status = "not_checked";
    info.release.note = "build-profile.json5 was not found; release signing config could not be inspected.";
    return info;
  }
  const text = fs.readFileSync(buildProfile, "utf8").replace(/^\uFEFF/, "");
  const signing = text.match(/signingConfigs\s*:\s*\[([\s\S]*?)\]/m);
  if (!signing) {
    info.release.status = "missing";
    info.release.note = "No signingConfigs block found in build-profile.json5.";
  } else if (!signing[1].trim()) {
    info.release.status = "missing";
    info.release.note = "signingConfigs is empty; release signing material is not configured.";
  } else {
    info.release.status = "configured";
    info.release.note = "build-profile.json5 contains signingConfigs; release signing still depends on referenced files being valid.";
  }
  return info;
}
function hdcResultStatus(results) {
  const failed = results.find(r => r.status !== 0 || r.error);
  return failed ? classifyFailure(failed) : "ok";
}
function cmdPreflight(rest) {
  const projectRaw = arg(rest, "--project", "");
  const project = projectRaw ? resolveRepoPath(projectRaw) : "";
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", project ? path.join(project, ".veripilot-deveco") : ".veripilot-deveco"));
  const d = detect({ includeMcp: true });
  ensureDir(artifacts);
  const hdcProbe = d.hdc ? runHdcRaw(d, ["list", "targets"], { timeoutMs: 30000 }) : { status: 127, stdout: "", stderr: "", error: "hdc not found", duration_ms: 0 };
  const targets = d.hdc && hdcProbe.status === 0 ? parseHdcTargets(hdcProbe.stdout) : [];
  const emulatorState = emulatorPreflightState(d);
  const preflight = {
    probe_status: "probed",
    generated_at: new Date().toISOString(),
    toolchain: toolchainStatus(d),
    device_targets: !d.hdc
      ? { status: "unavailable", targets: [], raw: "", error: "hdc not found" }
      : hdcProbe.status === 0
        ? { status: targets.length ? "connected" : "no_targets", targets, raw: stripAnsi(hdcProbe.stdout) }
        : { status: "failed", targets: [], raw: stripAnsi(`${hdcProbe.stdout || ""}\n${hdcProbe.stderr || ""}`), error: hdcProbe.error || "hdc list targets failed" },
    emulators: emulatorState.emulators,
    signing: projectSigningInfo(project),
    guidance: {
      device_targets: "device target state is runtime telemetry for later DevEco CLI workflows, not install remediation.",
      debug_signing: "debug signing material is not required for normal DevEco CLI build/run evidence.",
      release_signing: "report release signing as missing only when release packaging/distribution is in scope."
    }
  };
  const outFile = writeLog(artifacts, "preflight.json", JSON.stringify(preflight, null, 2) + "\n");
  const warnings = [
    ...(!d.devecocli ? ["devecocli not found; build/run/docs commands are unavailable until DEVECOCLI or PATH is fixed."] : []),
    ...(!d.hdc ? ["hdc not found; screenshot/layout/click commands are unavailable."] : []),
    ...emulatorState.warnings
  ];
  print(result("ok", {
    artifacts: [{ type: "verify_output", path: outFile }],
    preflight,
    warnings
  }), 0);
}
function cmdHdcTargets(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const r = runHdcRaw(d, ["list", "targets"], { timeoutMs: 30000 });
  const targets = r.status === 0 ? parseHdcTargets(r.stdout) : [];
  const logFile = writeLog(artifacts, "hdc-targets.log", commandLog("hdc list targets", r));
  const ok = r.status === 0;
  print(result(ok ? "ok" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    device_targets: ok
      ? { status: targets.length ? "connected" : "no_targets", targets, raw: stripAnsi(r.stdout) }
      : { status: "failed", targets: [], raw: stripAnsi(`${r.stdout || ""}\n${r.stderr || ""}`), error: r.error || "hdc list targets failed" },
    errors: ok ? [] : ["hdc target listing failed."]
  }), ok ? 0 : 1);
}
function cmdEmulatorLifecycle(rest, action) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  if (!d.devecocli) print(result("blocked", { errors: ["devecocli not found."] }), 2);
  const envName = action === "start" ? "VERIPILOT_DEVECO_EMULATOR_START_ARGS" : "VERIPILOT_DEVECO_EMULATOR_STOP_ARGS";
  const name = arg(rest, "--name", process.env.VERIPILOT_EMULATOR_NAME || "");
  const args = process.env[envName]
    ? splitArgs(process.env[envName])
    : ["emulator", action, ...(name ? [name] : [])];
  if (!process.env[envName] && !name) {
    print(result("blocked", { errors: [`--name or VERIPILOT_EMULATOR_NAME is required for emulator-${action}. Use emulator-list first.`] }), 2);
  }
  const r = runDeveco(d, args, { timeoutMs: Number(process.env.VERIPILOT_EMULATOR_TIMEOUT_MS || 120000) });
  const logFile = writeLog(artifacts, `emulator-${action}.log`, commandLog(`devecocli ${args.join(" ")}`, r));
  print(result(r.status === 0 ? "ok" : classifyFailure(r), {
    artifacts: [{ type: "verify_output", path: logFile }],
    errors: r.status === 0 ? [] : [`devecocli emulator ${action} failed.`]
  }), r.status === 0 ? 0 : 1);
}
function cmdSwipe(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const swipe = splitArgs(process.env.VERIPILOT_UI_SWIPE || [
    process.env.VERIPILOT_UI_X1,
    process.env.VERIPILOT_UI_Y1,
    process.env.VERIPILOT_UI_X2,
    process.env.VERIPILOT_UI_Y2,
    process.env.VERIPILOT_UI_DURATION || "600"
  ].filter(Boolean).join(" "));
  if (swipe.length < 4) print(result("blocked", { errors: ["Set VERIPILOT_UI_SWIPE=\"x1 y1 x2 y2 [duration]\" or VERIPILOT_UI_X1/Y1/X2/Y2 for swipe."] }), 2);
  const r = runHdc(d, ["shell", "uitest", "uiInput", "swipe", ...swipe], { timeoutMs: 30000 });
  const logFile = writeLog(artifacts, "swipe.log", commandLog(`hdc uitest uiInput swipe ${swipe.join(" ")}`, r));
  print(result(r.status === 0 ? "ok" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    errors: r.status === 0 ? [] : ["hdc swipe failed."]
  }), r.status === 0 ? 0 : 1);
}
function cmdInputText(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const text = process.env.VERIPILOT_UI_TEXT || "";
  const pair = process.env.VERIPILOT_UI_CLICK ? process.env.VERIPILOT_UI_CLICK.split(/[,\s]+/) : [];
  const x = process.env.VERIPILOT_UI_X || pair[0];
  const y = process.env.VERIPILOT_UI_Y || pair[1];
  if (!text) print(result("blocked", { errors: ["VERIPILOT_UI_TEXT is required for input-text."] }), 2);
  const base = x && y
    ? ["shell", "uitest", "uiInput", "inputText", String(x), String(y), text]
    : ["shell", "uitest", "uiInput", "text", text];
  const r = runHdc(d, base, { timeoutMs: 30000 });
  const logFile = writeLog(artifacts, "input-text.log", commandLog(`hdc ${base.slice(1).join(" ")}`, r));
  print(result(r.status === 0 ? "ok" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    errors: r.status === 0 ? [] : ["hdc input-text failed."]
  }), r.status === 0 ? 0 : 1);
}
function cmdKeyEvent(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const keys = splitArgs(process.env.VERIPILOT_KEY_EVENT || process.env.VERIPILOT_UI_KEY || "");
  if (!keys.length) print(result("blocked", { errors: ["VERIPILOT_KEY_EVENT is required for key-event."] }), 2);
  const r = runHdc(d, ["shell", "uitest", "uiInput", "keyEvent", ...keys], { timeoutMs: 30000 });
  const logFile = writeLog(artifacts, "key-event.log", commandLog(`hdc uitest uiInput keyEvent ${keys.join(" ")}`, r));
  print(result(r.status === 0 ? "ok" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    errors: r.status === 0 ? [] : ["hdc key-event failed."]
  }), r.status === 0 ? 0 : 1);
}
function collectLayoutNodes(value, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectLayoutNodes(item, out);
    return out;
  }
  out.push(value);
  for (const key of Object.keys(value)) {
    if (value[key] && typeof value[key] === "object") collectLayoutNodes(value[key], out);
  }
  return out;
}
function nodeValue(node, names) {
  for (const name of names) {
    if (node[name] !== undefined && node[name] !== null) return String(node[name]);
    const lower = Object.keys(node).find(key => key.toLowerCase() === name.toLowerCase());
    if (lower && node[lower] !== undefined && node[lower] !== null) return String(node[lower]);
  }
  return "";
}
function parseBounds(raw) {
  const text = String(raw || "");
  const m = text.match(/\[?\s*(-?\d+)\s*,\s*(-?\d+)\s*\]?\s*\[?\s*(-?\d+)\s*,\s*(-?\d+)\s*\]?/);
  if (!m) return null;
  const nums = m.slice(1).map(Number);
  return { left: nums[0], top: nums[1], right: nums[2], bottom: nums[3], x: Math.round((nums[0] + nums[2]) / 2), y: Math.round((nums[1] + nums[3]) / 2) };
}
function findLayoutNode(layout, selector) {
  const nodes = collectLayoutNodes(layout);
  return nodes.find(node => {
    const haystack = [
      nodeValue(node, ["text", "value", "description", "hint", "content", "label"]),
      nodeValue(node, ["id", "resourceId", "key", "name", "componentId"])
    ].join("\n");
    if (selector.text && haystack.includes(selector.text)) return true;
    if (selector.id && haystack.includes(selector.id)) return true;
    return false;
  }) || null;
}
function cmdClickByLayout(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const text = process.env.VERIPILOT_UI_TEXT || "";
  const id = process.env.VERIPILOT_UI_ID || "";
  if (!text && !id) print(result("blocked", { errors: ["VERIPILOT_UI_TEXT or VERIPILOT_UI_ID is required for click-by-layout."] }), 2);
  const stamp = Date.now();
  const remote = `/data/local/tmp/veripilot-ui-${stamp}.json`;
  const local = path.join(artifacts, `ui-layout-${stamp}.json`);
  ensureDir(artifacts);
  const r1 = runHdc(d, ["shell", "uitest", "dumpLayout", "-p", remote], { timeoutMs: 30000 });
  const r2 = r1.status === 0 ? runHdc(d, ["file", "recv", remote, local], { timeoutMs: 30000 }) : { status: 1, stdout: "", stderr: "dumpLayout failed", duration_ms: 0 };
  let node = null;
  let bounds = null;
  if (r1.status === 0 && r2.status === 0 && existsFile(local)) {
    try {
      const layout = JSON.parse(fs.readFileSync(local, "utf8").replace(/^\uFEFF/, ""));
      node = findLayoutNode(layout, { text, id });
      bounds = node ? parseBounds(nodeValue(node, ["bounds", "rect", "visibleBounds", "position"])) : null;
    } catch {}
  }
  const r3 = bounds ? runHdc(d, ["shell", "uitest", "uiInput", "click", String(bounds.x), String(bounds.y)], { timeoutMs: 30000 }) : { status: 1, stdout: "", stderr: "matching node or bounds not found", duration_ms: 0 };
  const logFile = writeLog(artifacts, "click-by-layout.log", [
    commandLog("hdc uitest dumpLayout", r1),
    commandLog("hdc file recv layout", r2),
    `selector_text=${text}`,
    `selector_id=${id}`,
    `matched_bounds=${bounds ? JSON.stringify(bounds) : "none"}`,
    commandLog("hdc uitest uiInput click by layout", r3)
  ].join("\n\n"));
  const ok = r1.status === 0 && r2.status === 0 && r3.status === 0 && Boolean(bounds);
  print(result(ok ? "ok" : hdcResultStatus([r1, r2, r3]), {
    artifacts: existsFile(local)
      ? [{ type: "verify_output", path: local }, { type: "verify_output", path: logFile }]
      : [{ type: "verify_output", path: logFile }],
    matched_node: node ? { bounds, text: nodeValue(node, ["text", "value", "description", "label"]), id: nodeValue(node, ["id", "resourceId", "componentId"]) } : null,
    errors: ok ? [] : ["hdc click-by-layout failed."]
  }), ok ? 0 : 1);
}
function cmdScreenshot(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const stamp = Date.now();
  const remote = `/data/local/tmp/veripilot-${stamp}.jpeg`;
  const local = path.join(artifacts, `screenshot-${stamp}.jpeg`);
  ensureDir(artifacts);
  const r1 = runHdc(d, ["shell", "snapshot_display", "-f", remote], { timeoutMs: 30000 });
  const r2 = r1.status === 0 ? runHdc(d, ["file", "recv", remote, local], { timeoutMs: 30000 }) : { status: 1, stdout: "", stderr: "snapshot failed", duration_ms: 0 };
  const logFile = writeLog(artifacts, "screenshot.log", [commandLog("hdc snapshot_display", r1), commandLog("hdc file recv", r2)].join("\n\n"));
  const ok = r1.status === 0 && r2.status === 0 && existsFile(local);
  print(result(ok ? "ok" : hdcResultStatus([r1, r2]), {
    artifacts: ok ? [{ type: "app_screenshot", path: local }, { type: "verify_output", path: logFile }] : [{ type: "verify_output", path: logFile }],
    errors: ok ? [] : ["hdc screenshot failed."]
  }), ok ? 0 : 1);
}
function cmdDumpLayout(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const stamp = Date.now();
  const remote = `/data/local/tmp/veripilot-ui-${stamp}.json`;
  const local = path.join(artifacts, `ui-layout-${stamp}.json`);
  ensureDir(artifacts);
  const r1 = runHdc(d, ["shell", "uitest", "dumpLayout", "-p", remote], { timeoutMs: 30000 });
  const r2 = r1.status === 0 ? runHdc(d, ["file", "recv", remote, local], { timeoutMs: 30000 }) : { status: 1, stdout: "", stderr: "dumpLayout failed", duration_ms: 0 };
  const logFile = writeLog(artifacts, "dump-layout.log", [commandLog("hdc uitest dumpLayout", r1), commandLog("hdc file recv", r2)].join("\n\n"));
  const ok = r1.status === 0 && r2.status === 0 && existsFile(local);
  print(result(ok ? "ok" : hdcResultStatus([r1, r2]), {
    artifacts: ok ? [{ type: "verify_output", path: local }, { type: "verify_output", path: logFile }] : [{ type: "verify_output", path: logFile }],
    errors: ok ? [] : ["hdc dump-layout failed."]
  }), ok ? 0 : 1);
}
function cmdClick(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const pair = process.env.VERIPILOT_UI_CLICK ? process.env.VERIPILOT_UI_CLICK.split(/[,\s]+/) : [];
  const x = process.env.VERIPILOT_UI_X || pair[0];
  const y = process.env.VERIPILOT_UI_Y || pair[1];
  if (!x || !y) print(result("blocked", { errors: ["Set VERIPILOT_UI_X/VERIPILOT_UI_Y or VERIPILOT_UI_CLICK=x,y for click."] }), 2);
  const r = runHdc(d, ["shell", "uitest", "uiInput", "click", String(x), String(y)], { timeoutMs: 30000 });
  const logFile = writeLog(artifacts, "click.log", commandLog(`hdc uitest uiInput click ${x} ${y}`, r));
  print(result(r.status === 0 ? "ok" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    errors: r.status === 0 ? [] : ["hdc click failed."]
  }), r.status === 0 ? 0 : 1);
}
function cmdUnlock(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const swipe = splitArgs(process.env.VERIPILOT_UNLOCK_SWIPE || "660 2500 660 300 600");
  const r = runHdc(d, ["shell", "uitest", "uiInput", "swipe", ...swipe], { timeoutMs: 30000 });
  const logFile = writeLog(artifacts, "unlock.log", commandLog(`hdc uitest uiInput swipe ${swipe.join(" ")}`, r));
  print(result(r.status === 0 ? "ok" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    errors: r.status === 0 ? [] : ["hdc unlock swipe failed."]
  }), r.status === 0 ? 0 : 1);
}
function cmdAaStart(rest) {
  const artifacts = resolveRepoPath(arg(rest, "--artifacts", ".veripilot-deveco"));
  const d = detect();
  const bundle = process.env.VERIPILOT_BUNDLE_NAME;
  const ability = process.env.VERIPILOT_ABILITY || "EntryAbility";
  if (!bundle) print(result("blocked", { errors: ["VERIPILOT_BUNDLE_NAME is required for aa-start."] }), 2);
  const r = runHdc(d, ["shell", "aa", "start", "-a", ability, "-b", bundle], { timeoutMs: 30000 });
  const logFile = writeLog(artifacts, "aa-start.log", commandLog(`hdc aa start -a ${ability} -b ${bundle}`, r));
  print(result(r.status === 0 ? "ok" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    errors: r.status === 0 ? [] : ["hdc aa-start failed."]
  }), r.status === 0 ? 0 : 1);
}

function runCli(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log("deveco-cli-adapter.js doctor|preflight|create|build|clean|run|device-list|hdc-targets|emulator-list|emulator-start|emulator-stop|log|docs-catalog|docs-search|docs-read|screenshot|dump-layout|click|click-by-layout|swipe|input-text|key-event|unlock|aa-start");
    process.exit(0);
  }
  try {
    if (cmd === "doctor") {
      const out = doctorJson();
      print(out, ["available", "partial"].includes(out.status) ? 0 : 1);
    }
    else if (cmd === "preflight") cmdPreflight(rest);
    else if (cmd === "create") cmdCreate(rest);
    else if (cmd === "build") cmdBuild(rest, false);
    else if (cmd === "clean") cmdBuild(rest, true);
    else if (cmd === "run") cmdRun(rest);
    else if (cmd === "device-list") simpleDeveco("device-list", ["device", "list"], rest);
    else if (cmd === "hdc-targets") cmdHdcTargets(rest);
    else if (cmd === "emulator-list") simpleDeveco("emulator-list", ["emulator", "list"], rest);
    else if (cmd === "emulator-start") cmdEmulatorLifecycle(rest, "start");
    else if (cmd === "emulator-stop") cmdEmulatorLifecycle(rest, "stop");
    else if (cmd === "log") cmdLog(rest);
    else if (cmd === "docs-catalog" || cmd === "docs-search" || cmd === "docs-read") cmdDocs(cmd, rest);
    else if (cmd === "screenshot") cmdScreenshot(rest);
    else if (cmd === "dump-layout") cmdDumpLayout(rest);
    else if (cmd === "click") cmdClick(rest);
    else if (cmd === "click-by-layout") cmdClickByLayout(rest);
    else if (cmd === "swipe") cmdSwipe(rest);
    else if (cmd === "input-text") cmdInputText(rest);
    else if (cmd === "key-event") cmdKeyEvent(rest);
    else if (cmd === "unlock") cmdUnlock(rest);
    else if (cmd === "aa-start") cmdAaStart(rest);
    else print(result("failed", { errors: [`unknown command: ${cmd}`] }), 1);
  } catch (e) {
    print(result("failed", { errors: [e.message] }), 1);
  }
}

module.exports = {
  defaultCliHomes,
  defaultSdkHomes,
  defaultStudioHomes,
  detect,
  doctorJson,
  normalizeStudioHomeCandidate,
  resolveCliHome,
  resolveDevEcoCli,
  resolveSdkHome,
  resolveStudioHome,
  runCli
};

if (require.main === module) runCli();
