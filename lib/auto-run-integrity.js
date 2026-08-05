#!/usr/bin/env node
// auto-run-integrity.js - shared provenance checks for actions authorized by pilot-auto.
const safeArtifacts = require("./safe-artifacts.js");

const RUN_SCHEMA = "veripilot.auto_run.v1";
const EVENT_SCHEMA = "veripilot.auto_event.v1";

function timestamp(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function readEvents(reqDir) {
  try {
    const loaded = safeArtifacts.readArtifactFileIfExists(
      reqDir,
      "veripilot-auto-events.jsonl",
      "auto-run event log"
    );
    if (!loaded.exists) {
      return { ok: false, reason: "auto-run event log is missing or unsafe", events: [] };
    }
    const lines = loaded.text.replace(/^\uFEFF/, "")
      .split(/\r?\n/).filter(Boolean);
    const events = lines.map(JSON.parse);
    if (events.some(event => !event || event.schema_version !== EVENT_SCHEMA
        || !event.event || timestamp(event.generated_at) === null)) {
      return { ok: false, reason: "auto-run event log contains an invalid event", events: [] };
    }
    return { ok: true, reason: "", events };
  } catch {
    return { ok: false, reason: "auto-run event log is invalid", events: [] };
  }
}

function inspectAction(reqDir, run, actionAt, options = {}) {
  const fail = reason => ({ ok: false, reason });
  if (!run || run.schema_version !== RUN_SCHEMA || typeof run.run_id !== "string"
      || run.run_id.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(run.run_id)) {
    return fail("auto action is not bound to a valid auto run");
  }
  if (options.expectedRunId && run.run_id !== options.expectedRunId) {
    return fail("auto action run_id does not match its bound auto run");
  }
  const start = timestamp(run.started_at);
  const action = timestamp(actionAt);
  if (start === null || action === null) return fail("auto run/action timestamp is missing or invalid");
  if (action > Date.now()) return fail("auto action timestamp is outside its run interval");
  if (options.expectedStartedAt && run.started_at !== options.expectedStartedAt) {
    return fail("auto run started_at does not match its bound auto run");
  }
  if (!new Set(["running", "ended"]).has(run.status)) return fail("auto run status is invalid");
  if (options.requireRunning && run.status !== "running") return fail("auto run is not currently running");

  let end = null;
  if (run.status === "running") {
    if (run.ended_at !== null && run.ended_at !== undefined && run.ended_at !== "") {
      return fail("running auto run must not have ended_at");
    }
  } else {
    end = timestamp(run.ended_at);
    if (end === null || end < start || end > Date.now()) return fail("ended auto run has an invalid interval");
  }
  if (action < start || (end !== null && action > end)) {
    return fail("auto action timestamp is outside its run interval");
  }

  const log = readEvents(reqDir);
  if (!log.ok) return fail(log.reason);
  const startEvent = log.events.find(event => {
    if (event.event !== "veripilot_auto_run_start" || event.veripilot_auto_run_id !== run.run_id) return false;
    const generated = timestamp(event.generated_at);
    if (generated === null || generated < start || generated > action) return false;
    return !event.started_at || event.started_at === run.started_at;
  });
  if (!startEvent) return fail("auto run has no matching start event before the action");

  if (run.status === "ended") {
    const stopEvent = log.events.find(event => {
      if (event.event !== "veripilot_auto_run_stop" || event.veripilot_auto_run_id !== run.run_id) return false;
      const generated = timestamp(event.generated_at);
      if (generated === null || generated < end) return false;
      return !event.ended_at || event.ended_at === run.ended_at;
    });
    if (!stopEvent) return fail("ended auto run has no matching stop event");
  }
  return { ok: true, reason: "", run, start_event: startEvent };
}

module.exports = { EVENT_SCHEMA, RUN_SCHEMA, inspectAction, readEvents, timestamp };
