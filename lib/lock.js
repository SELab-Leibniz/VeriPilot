#!/usr/bin/env node
// lock.js — atomic PROJECT_PATH lock with ownership validation.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SCHEMA_VERSION = "veripilot.project_lock.v2";
const DEFAULT_LEASE_MS = 30 * 60 * 1000;
const INVALID_LOCK_GRACE_MS = 30 * 1000;
const TAKEOVER_GUARD_SCHEMA_VERSION = "veripilot.project_lock.takeover.v1";
const TAKEOVER_GUARD_PREFIX = ".veripilot.lock.takeover-";
const TAKEOVER_GUARD_LEASE_MS = 10 * 1000;
const TAKEOVER_GUARD_ATTEMPTS = 12;
const HELP = `lock.js — atomic project lock with stale detection
  acquire <project-dir> <req-id> [--pid <pid>] [--json]
  release <project-dir> <req-id> --token <token> [--json]
  check <project-dir> [--json]

Acquire uses exclusive file creation and a bounded dead-owner recovery lease.
A live owner remains exclusive after the deadline; release requires the same
request id and the unguessable token returned by acquire.`;

function lockPath(dir) {
  return path.join(path.resolve(dir), ".veripilot.lock");
}

function sleepMs(ms) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(signal, 0, 0, ms);
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function readRegularFileNoFollow(file, expectedStat = null) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(file, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()
        || (expectedStat && (stat.dev !== expectedStat.dev || stat.ino !== expectedStat.ino))) {
      throw new Error("guard path changed or is not a regular file");
    }
    return { raw: fs.readFileSync(fd), stat };
  } finally {
    fs.closeSync(fd);
  }
}

function ownerPid(argv = process.argv) {
  const index = argv.indexOf("--pid");
  const value = index >= 0 ? Number(argv[index + 1]) : (process.ppid || process.pid);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("--pid must be a positive integer");
  return value;
}

function alive(pid) {
  if (!Number.isSafeInteger(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

function readLock(dir) {
  const file = lockPath(dir);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error && error.code === "ENOENT") return { value: null, stat: null, error: null };
    return { value: null, stat: null, error: error.message };
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return { value: null, stat, error: "lock path is not a regular file", fingerprint: null };
  let raw;
  try {
    raw = fs.readFileSync(file);
  } catch (error) {
    return { value: null, stat, error: error.message, fingerprint: null };
  }
  const fingerprint = sha256(raw);
  try {
    const value = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
    return { value, stat, error: null, fingerprint };
  } catch (error) {
    return { value: null, stat, error: `malformed lock JSON: ${error.message}`, fingerprint };
  }
}

function validTakeoverGuard(record, expectedToken, now = Date.now()) {
  const createdAt = Date.parse(record && record.created_at || "");
  const leaseExpiresAt = Date.parse(record && record.lease_expires_at || "");
  return Boolean(record
    && record.schema_version === TAKEOVER_GUARD_SCHEMA_VERSION
    && record.owner_token === expectedToken
    && /^[a-f0-9]{48}$/i.test(expectedToken)
    && Number.isSafeInteger(Number(record.owner_pid))
    && Number(record.owner_pid) > 0
    && typeof record.req_id === "string"
    && record.req_id.trim()
    && Number.isFinite(createdAt)
    && Number.isFinite(leaseExpiresAt)
    && createdAt <= now + 1000
    && leaseExpiresAt > createdAt
    && leaseExpiresAt <= createdAt + TAKEOVER_GUARD_LEASE_MS + 1000);
}

function readTakeoverGuard(file, token) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return { ignored: true, file, token, stat };
  let opened;
  try {
    opened = readRegularFileNoFollow(file, stat);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    if (error && error.code === "ELOOP") return { ignored: true, file, token, stat };
    throw error;
  }
  const raw = opened.raw;
  let record = null;
  try { record = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")); } catch {}
  const now = Date.now();
  const valid = validTakeoverGuard(record, token, now);
  const ageMs = Math.max(0, now - stat.mtimeMs);
  return {
    file,
    token,
    stat,
    record,
    fingerprint: sha256(raw),
    active: valid ? Date.parse(record.lease_expires_at) > now : ageMs < INVALID_LOCK_GRACE_MS,
    reason: valid ? "bounded guard lease" : "invalid guard recovery grace"
  };
}

function removeTakeoverGuardFile(observed) {
  if (!observed || observed.ignored) return false;
  const quarantine = `${observed.file}.quarantine-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.renameSync(observed.file, quarantine);
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
  try {
    const quarantineStat = fs.lstatSync(quarantine);
    const { raw } = readRegularFileNoFollow(quarantine, quarantineStat);
    if (!observed.fingerprint || sha256(raw) !== observed.fingerprint) {
      if (!fs.existsSync(observed.file)) fs.renameSync(quarantine, observed.file);
      throw new Error("takeover guard changed while attempting recovery");
    }
    fs.unlinkSync(quarantine);
    return true;
  } catch (error) {
    if (fs.existsSync(quarantine) && !fs.existsSync(observed.file)) fs.renameSync(quarantine, observed.file);
    throw error;
  }
}

function scanTakeoverGuards(project) {
  const active = [];
  for (const name of fs.readdirSync(project)) {
    if (!name.startsWith(TAKEOVER_GUARD_PREFIX)) continue;
    const token = name.slice(TAKEOVER_GUARD_PREFIX.length);
    if (!/^[a-f0-9]{48}$/i.test(token)) continue;
    const observed = readTakeoverGuard(path.join(project, name), token);
    if (!observed || observed.ignored) continue;
    if (observed.active) active.push(observed);
    else removeTakeoverGuardFile(observed);
  }
  return active;
}

function createTakeoverGuard(project, reqId, pid) {
  const ownerToken = crypto.randomBytes(24).toString("hex");
  const file = path.join(project, `${TAKEOVER_GUARD_PREFIX}${ownerToken}`);
  const record = {
    schema_version: TAKEOVER_GUARD_SCHEMA_VERSION,
    owner_pid: pid,
    owner_token: ownerToken,
    created_at: new Date().toISOString(),
    lease_expires_at: new Date(Date.now() + TAKEOVER_GUARD_LEASE_MS).toISOString(),
    req_id: String(reqId).trim()
  };
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + "\n", "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const observed = readTakeoverGuard(file, ownerToken);
  if (!observed || observed.ignored || !observed.active) {
    throw new Error("could not establish a valid takeover guard");
  }
  return { ...observed, project };
}

function releaseTakeoverGuard(guard) {
  if (!guard) return;
  const current = readTakeoverGuard(guard.file, guard.token);
  if (!current) return;
  if (current.ignored
      || current.fingerprint !== guard.fingerprint
      || !current.record
      || current.record.owner_token !== guard.token) {
    throw new Error("takeover guard ownership changed before release");
  }
  removeTakeoverGuardFile(current);
}

function acquireTakeoverGuard(dir, reqId, pid) {
  if (!String(reqId || "").trim()) throw new Error("req-id required");
  const project = path.resolve(dir);
  const projectStat = fs.statSync(project);
  if (!projectStat.isDirectory()) throw new Error(`project directory not found: ${project}`);
  for (let attempt = 0; attempt < TAKEOVER_GUARD_ATTEMPTS; attempt += 1) {
    const own = createTakeoverGuard(project, reqId, pid);
    let acquired = false;
    try {
      // Let contenders publish their immutable claims before deciding. A process
      // that arrives later will see this claim and cannot enter concurrently.
      sleepMs(2);
      const others = scanTakeoverGuards(project).filter(item => item.file !== own.file);
      if (others.length === 0) {
        acquired = true;
        return own;
      }
    } finally {
      if (!acquired) {
        const current = readTakeoverGuard(own.file, own.token);
        if (current && (!current.ignored && current.fingerprint === own.fingerprint)) {
          removeTakeoverGuardFile(current);
        }
      }
    }
    sleepMs(2 + crypto.randomBytes(1)[0] % 7);
  }
  throw new Error("project lock acquisition is already in progress");
}

function validV2Lock(lock, now = Date.now()) {
  const createdAt = Date.parse(lock && lock.created_at || "");
  const leaseExpiresAt = Date.parse(lock && lock.lease_expires_at || "");
  return Boolean(lock
    && lock.schema_version === SCHEMA_VERSION
    && typeof lock.req_id === "string"
    && lock.req_id.trim()
    && Number.isSafeInteger(Number(lock.owner_pid))
    && Number(lock.owner_pid) > 0
    && typeof lock.owner_token === "string"
    && /^[a-f0-9]{32,}$/i.test(lock.owner_token)
    && Number.isFinite(createdAt)
    && Number.isFinite(leaseExpiresAt)
    && createdAt <= now + 1000
    && leaseExpiresAt > createdAt
    && leaseExpiresAt <= createdAt + DEFAULT_LEASE_MS + 1000);
}

function validLockIsHeld(lock, now = Date.now()) {
  return validV2Lock(lock, now)
    && (Date.parse(lock.lease_expires_at) > now || alive(lock.owner_pid));
}

function inspectLock(dir) {
  const read = readLock(dir);
  if (read.error) {
    const ageMs = read.stat ? Math.max(0, Date.now() - read.stat.mtimeMs) : 0;
    const recoverable = Boolean(read.fingerprint && ageMs >= INVALID_LOCK_GRACE_MS);
    return {
      status: recoverable ? "stale" : "invalid",
      lock: null,
      reason: recoverable
        ? `${read.error}; invalid lock is older than the recovery grace period`
        : `${read.error}; refusing recovery until the ${INVALID_LOCK_GRACE_MS}ms grace period expires`,
      path: lockPath(dir),
      fingerprint: read.fingerprint || null
    };
  }
  if (!read.value) return { status: "free", lock: null, reason: null, path: lockPath(dir) };
  if (!validV2Lock(read.value)) {
    const legacyPid = Number(read.value && read.value.owner_pid);
    const invalidV2 = read.value && read.value.schema_version === SCHEMA_VERSION;
    const ageMs = read.stat ? Math.max(0, Date.now() - read.stat.mtimeMs) : 0;
    const invalidV2Recoverable = invalidV2 && ageMs >= INVALID_LOCK_GRACE_MS;
    return {
      status: invalidV2 ? (invalidV2Recoverable ? "stale" : "invalid") : alive(legacyPid) ? "invalid" : "stale",
      lock: read.value,
      reason: invalidV2 && !invalidV2Recoverable
        ? `lock does not satisfy the v2 ownership contract; refusing recovery until the ${INVALID_LOCK_GRACE_MS}ms grace period expires`
        : "lock does not satisfy the v2 ownership contract",
      path: lockPath(dir),
      fingerprint: read.fingerprint
    };
  }
  const leaseExpiresAt = Date.parse(read.value.lease_expires_at || read.value.created_at || "");
  const leaseActive = Number.isFinite(leaseExpiresAt)
    && (read.value.lease_expires_at ? leaseExpiresAt : leaseExpiresAt + DEFAULT_LEASE_MS) > Date.now();
  const ownerAlive = alive(read.value.owner_pid);
  const held = leaseActive || ownerAlive;
  return {
    status: held ? "held" : "stale",
    lock: read.value,
    reason: leaseActive
      ? ownerAlive ? null : "owner process ended; dead-owner recovery lease remains active"
      : ownerAlive
        ? "dead-owner recovery lease expired, but the owner process is still alive; preserving exclusive ownership"
        : "owner process is not alive and the recovery lease expired",
    path: lockPath(dir),
    fingerprint: read.fingerprint
  };
}

function createExclusive(dir, reqId, pid, options = {}) {
  if (!String(reqId || "").trim()) throw new Error("req-id required");
  const requestedLeaseMs = options.leaseMs === undefined ? DEFAULT_LEASE_MS : Number(options.leaseMs);
  if (!Number.isSafeInteger(requestedLeaseMs) || requestedLeaseMs <= 0 || requestedLeaseMs > DEFAULT_LEASE_MS) {
    throw new Error(`leaseMs must be a positive integer no greater than ${DEFAULT_LEASE_MS}`);
  }
  const project = path.resolve(dir);
  const projectStat = fs.statSync(project);
  if (!projectStat.isDirectory()) throw new Error(`project directory not found: ${project}`);
  const record = {
    schema_version: SCHEMA_VERSION,
    owner_pid: pid,
    owner_token: crypto.randomBytes(24).toString("hex"),
    created_at: new Date().toISOString(),
    lease_expires_at: new Date(Date.now() + requestedLeaseMs).toISOString(),
    req_id: String(reqId).trim()
  };
  const file = lockPath(project);
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + "\n", "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return record;
}

function removeStaleLock(dir, observed) {
  const file = lockPath(dir);
  const quarantine = `${file}.stale-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  fs.renameSync(file, quarantine);
  try {
    const raw = fs.readFileSync(quarantine);
    const fingerprint = sha256(raw);
    const same = Boolean(observed.fingerprint && fingerprint === observed.fingerprint);
    let moved = null;
    try { moved = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")); } catch {}
    const movedInspection = validLockIsHeld(moved);
    if (!same || movedInspection) {
      if (!fs.existsSync(file)) fs.renameSync(quarantine, file);
      throw new Error("lock changed while attempting stale takeover");
    }
  } finally {
    if (fs.existsSync(quarantine)) fs.unlinkSync(quarantine);
  }
}

function acquireLock(dir, reqId, pid = ownerPid(), options = {}) {
  const guard = acquireTakeoverGuard(dir, `acquire:${reqId}`, process.pid);
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = inspectLock(dir);
      if (current.status === "held") {
        throw new Error(`locked by live pid ${current.lock.owner_pid} (req ${current.lock.req_id})`);
      }
      if (current.status === "invalid") throw new Error(`invalid project lock: ${current.reason}`);
      if (current.status === "stale") removeStaleLock(dir, current);
      try {
        return createExclusive(dir, reqId, pid, options);
      } catch (error) {
        if (!error || error.code !== "EEXIST") throw error;
      }
    }
    throw new Error("could not acquire project lock after concurrent changes");
  } finally {
    releaseTakeoverGuard(guard);
  }
}

function releaseLock(dir, reqId, options = {}) {
  const guard = acquireTakeoverGuard(dir, `release:${reqId}`, process.pid);
  try {
    const current = inspectLock(dir);
    if (current.status === "free") return { released: false, reason: "already free" };
    if (current.status === "invalid") throw new Error(`invalid project lock: ${current.reason}`);
    const lock = current.lock || {};
    const tokenMatches = options.token && options.token === lock.owner_token;
    const requestMatches = String(reqId || "") === String(lock.req_id || "");
    if (!tokenMatches || !requestMatches) {
      throw new Error(`lock ownership mismatch (held by pid ${lock.owner_pid}, req ${lock.req_id})`);
    }
    const file = lockPath(dir);
    const quarantine = `${file}.release-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
    try {
      fs.renameSync(file, quarantine);
    } catch (error) {
      if (error && error.code === "ENOENT") return { released: false, reason: "already free" };
      throw error;
    }
    let moved = null;
    try {
      const raw = fs.readFileSync(quarantine);
      const fingerprint = sha256(raw);
      if (!current.fingerprint || fingerprint !== current.fingerprint) throw new Error("lock changed while attempting release");
      moved = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
      if (!validV2Lock(moved)
          || moved.req_id !== reqId
          || moved.owner_token !== options.token) {
        throw new Error("lock ownership changed while attempting release");
      }
      fs.unlinkSync(quarantine);
      return { released: true, reason: null, lock: moved };
    } catch (error) {
      if (fs.existsSync(quarantine) && !fs.existsSync(file)) fs.renameSync(quarantine, file);
      throw error;
    }
  } finally {
    releaseTakeoverGuard(guard);
  }
}

function runCli(argv = process.argv.slice(2)) {
  const [cmd, dir, reqId, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return 0;
  }
  if (!dir) throw new Error("project-dir required");
  const json = argv.includes("--json");
  if (cmd === "check") {
    const result = inspectLock(dir);
    if (json) {
      const safe = result.lock ? { ...result, lock: { ...result.lock, owner_token: "[redacted]" } } : result;
      console.log(JSON.stringify(safe, null, 2));
    }
    else if (result.status === "held") console.log(`held by pid ${result.lock.owner_pid} (req ${result.lock.req_id})`);
    else console.log(result.status);
    return result.status === "invalid" ? 1 : 0;
  }
  if (cmd === "acquire") {
    const record = acquireLock(dir, reqId, ownerPid(argv));
    if (json) console.log(JSON.stringify({ status: "acquired", lock: record }, null, 2));
    else console.log(`lock acquired token=${record.owner_token}`);
    return 0;
  }
  if (cmd === "release") {
    const tokenIndex = argv.indexOf("--token");
    const token = tokenIndex >= 0 ? argv[tokenIndex + 1] : null;
    if (!token) throw new Error("release requires --token from lock acquisition");
    const result = releaseLock(dir, reqId, { token });
    if (json) {
      const safe = result.lock ? { ...result, lock: { ...result.lock, owner_token: "[redacted]" } } : result;
      console.log(JSON.stringify({ status: result.released ? "released" : "free", ...safe }, null, 2));
    }
    else console.log(result.released ? "lock released" : "lock already free");
    return 0;
  }
  throw new Error(`unknown command: ${cmd}`);
}

module.exports = {
  SCHEMA_VERSION,
  INVALID_LOCK_GRACE_MS,
  TAKEOVER_GUARD_PREFIX,
  acquireLock,
  inspectLock,
  releaseLock,
  runCli
};

if (require.main === module) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error("lock.js error:", error.message);
    process.exitCode = 1;
  }
}
