# Device Capability Increment: toolchain discovery, aa-stop, hvigorw build fallback

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable real HarmonyOS device workflows on this machine: discover `~/Documents/command-line-tools`, add the spec-mandated stop-without-uninstall capability (`aa-stop`), and let `build` fall back to `hvigorw` when `devecocli` is absent — unblocking real builds of ToDoListArkTS-Demo.

**Architecture:** All changes live in `adapters/deveco-cli/` (bin/deveco-cli-adapter.js + veripilot.capability.json) following the adapter's existing patterns: `detect()` discovery, `runHdc`/`runCapture` execution, `writeLog` + `result()` evidence, `validatedRemoteToken` input safety. Tests extend `tests/deveco-cli-adapter-test.js` with fake executables + env overrides (existing convention).

**Tech Stack:** Node.js ≥ 20 CommonJS; no new dependencies.

## Global Constraints

- Spec (VeriPilot-Workflow.html 步骤 8 / VeriPilot-Verifier.html 当前自动化边界): persistence acceptance needs "不卸载、不清除数据地终止应用进程并重新启动" with saved termination + restart evidence — `aa-stop` provides termination + pid evidence; restart reuses existing `aa-start`.
- `run` keeps requiring devecocli (its uninstall-by-default semantics are documented); only `build`/`clean` gain the hvigorw fallback.
- Machine facts: DevEco Studio at `/Applications/DevEco-Studio.app` (SDK+hdc+Emulator found); command-line-tools at `~/Documents/command-line-tools` (bin/hvigorw, bin/ohpm present; devecocli NOT installed).
- `npm test` green after every task.

---

### Task 1: macOS default cliHome discovery

**Files:** Modify `adapters/deveco-cli/bin/deveco-cli-adapter.js` (`defaultCliHomes`, ~line 235), `adapters/deveco-cli/veripilot.capability.json` (discovery array). Test: `tests/deveco-cli-adapter-test.js`.

- [ ] Failing test: fixture home with `Documents/command-line-tools/version.txt`; run `doctor --json` with `env HOME=<fixture>` and HARMONY_CLI_HOME/... unset → `cliHome` resolved.
- [ ] Implement:

```js
function defaultCliHomes(options = {}) {
  const env = envFor(options);
  if (platformFor(options) === "win32") return [DEFAULT_WINDOWS_CLI_HOME];
  const home = env.HOME || "";
  return home ? [path.join(home, "Documents", "command-line-tools")] : [];
}
```

Manifest discovery gains `{ "path_hint": "${env.HOME}/Documents/command-line-tools", "expects": ["version.txt"] }`.
- [ ] `npm test`; commit `feat(deveco-cli): discover user-local command-line-tools on macOS/linux`.

### Task 2: `aa-stop` command (force-stop + pid evidence)

**Files:** adapter js (new `cmdAaStop` next to `cmdAaStart` ~line 1348; dispatch, usage line, hdc availability list ~line 514), manifest (new `aa-stop` command entry: argv like aa-start, side_effects `["device_io","write_artifacts"]`, evidence `["verify_output"]`, output_schema `veripilot.adapter_result.v1`). Test: fake stateful `hdc` (pidof → "1234" on first call via counter file, "" after; `aa force-stop` exit 0).

- [ ] Failing test: run `aa-stop` with `VERIPILOT_BUNDLE_NAME=com.example.todo` → result `ok`, `process.pid_before === "1234"`, `process.pid_after === null`, `aa-stop.log` exists with three command logs. Failure path: force-stop exit 1 → status failed, exit 1. Missing bundle → blocked, exit 2.
- [ ] Implement:

```js
function cmdAaStop(rest) {
  const artifacts = artifactsDirectory(rest);
  const d = detect();
  const bundle = process.env.VERIPILOT_BUNDLE_NAME;
  if (!bundle) print(result("blocked", { errors: ["VERIPILOT_BUNDLE_NAME is required for aa-stop."] }), 2);
  const safeBundle = validatedRemoteToken(bundle, "VERIPILOT_BUNDLE_NAME", /^[A-Za-z][A-Za-z0-9_.]{0,255}$/);
  const before = runHdc(d, ["shell", "pidof", safeBundle], { timeoutMs: 15000 });
  const stop = runHdc(d, ["shell", "aa", "force-stop", safeBundle], { timeoutMs: 30000 });
  const after = runHdc(d, ["shell", "pidof", safeBundle], { timeoutMs: 15000 });
  const pidBefore = stripAnsi(before.stdout || "").trim();
  const pidAfter = stripAnsi(after.stdout || "").trim();
  const stillRunning = stop.status === 0 && pidAfter !== "";
  const logFile = writeLog(artifacts, "aa-stop.log", [
    commandLog(`hdc shell pidof ${safeBundle} (before)`, before),
    commandLog(`hdc shell aa force-stop ${safeBundle}`, stop),
    commandLog(`hdc shell pidof ${safeBundle} (after)`, after)
  ].join("\n"));
  print(result(stop.status !== 0 ? hdcResultStatus([stop]) : stillRunning ? "partial" : "ok", {
    artifacts: [{ type: "verify_output", path: logFile }],
    process: { pid_before: pidBefore || null, pid_after: pidAfter || null },
    warnings: stillRunning
      ? ["Process still reports a pid after force-stop; termination evidence is incomplete."]
      : (pidBefore === "" ? ["Process was not running before force-stop."] : []),
    errors: stop.status === 0 ? [] : ["hdc aa force-stop failed."]
  }), stop.status === 0 && !stillRunning ? 0 : 1);
}
```

- [ ] `npm test`; commit `feat(deveco-cli): aa-stop terminates app without uninstall, with pid evidence`.

### Task 3: hvigorw build fallback (+ ohpm dependency install)

**Files:** adapter js (`detect()` gains `hvigorw`/`ohpm` resolution from cliHome + tools entries; `cmdBuild` fallback branch; doctor availability: `build`/`clean` available when devecocli OR hvigorw), manifest unchanged (build argv already generic). Test: fixture cliHome with fake `bin/hvigorw` (creates `entry/build/default/outputs/default/entry-default-unsigned.hap`, exit 0) and fake `bin/ohpm`; env clears DEVECOCLI → build returns ok with `hap_artifact`; neither tool → blocked.

- [ ] Failing test as above.
- [ ] Implement — in `detect()` after `emulator`:

```js
  const hvigorw = cliHome ? firstExisting([
    path.join(cliHome, "bin", platform === "win32" ? "hvigorw.bat" : "hvigorw"),
    path.join(cliHome, "hvigor", "bin", platform === "win32" ? "hvigorw.bat" : "hvigorw")
  ]) : null;
  const ohpm = cliHome ? firstExisting([
    path.join(cliHome, "bin", platform === "win32" ? "ohpm.bat" : "ohpm"),
    path.join(cliHome, "ohpm", "bin", platform === "win32" ? "ohpm.bat" : "ohpm")
  ]) : null;
```

(add both to `tools` when found and to the returned object). In `cmdBuild`, replace the blocked line with a fallback branch: when `!d.devecocli && d.hvigorw`, run ohpm install (only if `oh_modules` missing and `d.ohpm`), then `runCapture(d.hvigorw, args, { cwd: project, env: { ...process.env, DEVECO_SDK_HOME: d.sdk, HOS_SDK_HOME: d.sdk }, timeoutMs })` with default args `["assembleHap", "--mode", "module", "-p", "product=default", "--no-daemon"]` (`VERIPILOT_HVIGOR_BUILD_ARGS` override; clean → `["clean", "--no-daemon"]`), same hapSnapshot/changedHaps/no-fresh-HAP semantics and `build.log` evidence labeled `hvigorw`.
- [ ] `npm test`; live E2E: real `build` against `/Users/rshu/Documents/GitHub/ToDoListArkTS-Demo` with the real toolchain (result recorded as evaluation evidence; failure = logged gap, not a blocker).
- [ ] Commit `feat(deveco-cli): hvigorw build fallback with ohpm dependency install`.
