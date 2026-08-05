#!/usr/bin/env node
// safe-artifacts.js - non-symlink artifact directories and root-file writes.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const projectLock = require("./lock.js");

const heldWriteLocks = new Map();
const WRITE_LOCK_LEASE_MS = 5 * 1000;

function regularDirectory(dir, label) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${label} must be a regular non-symlink directory`);
}
function requestRoot(reqDir) {
  const requested = path.resolve(reqDir);
  regularDirectory(requested, "request directory");
  return fs.realpathSync(requested);
}
function root(reqDir) {
  const reqRoot = requestRoot(reqDir);
  const artifacts = path.join(reqRoot, "artifacts");
  try { regularDirectory(artifacts, "artifacts directory"); }
  catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
    fs.mkdirSync(artifacts);
    regularDirectory(artifacts, "artifacts directory");
  }
  const real = fs.realpathSync(artifacts);
  if (path.dirname(real) !== reqRoot) throw new Error("artifacts directory escapes request directory");
  return real;
}
function rootFile(reqDir, name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(name || ""))) throw new Error(`unsafe artifact filename: ${name}`);
  return path.join(root(reqDir), name);
}
function rejectExistingSymlink(file) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error(`artifact file must not be a symlink: ${file}`);
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
  }
}
function safeRootName(name, label = "request-root filename") {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(name || ""))) throw new Error(`unsafe ${label}: ${name}`);
  return String(name);
}
function requestRootFile(reqDir, name) {
  return path.join(requestRoot(reqDir), safeRootName(name));
}
function readRegularFileIfExists(requestedFile, label = "file") {
  const requestedParent = path.resolve(path.dirname(requestedFile));
  regularDirectory(requestedParent, `${label} parent directory`);
  const parent = fs.realpathSync(requestedParent);
  const name = safeRootName(path.basename(requestedFile), `${label} filename`);
  const file = path.join(parent, name);
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd = null;
  try {
    let initial;
    try { initial = fs.lstatSync(file); }
    catch (error) {
      if (error && error.code === "ENOENT") return { exists: false, file, buffer: null, text: null };
      throw error;
    }
    if (!initial.isFile() || initial.isSymbolicLink()) {
      throw new Error(`${label} must be a regular non-symlink file: ${file}`);
    }
    if (Number(initial.nlink) !== 1) throw new Error(`${label} must have exactly one hard link: ${file}`);
    try { fd = fs.openSync(file, flags); }
    catch (error) {
      if (error && error.code === "ENOENT") throw new Error(`${label} changed while it was being read: ${file}`);
      throw error;
    }
    const opened = fs.fstatSync(fd);
    let named;
    try { named = fs.lstatSync(file); }
    catch (error) {
      if (error && error.code === "ENOENT") throw new Error(`${label} changed while it was being read: ${file}`);
      throw error;
    }
    if (!opened.isFile() || !named.isFile() || named.isSymbolicLink()) {
      throw new Error(`${label} must be a regular non-symlink file: ${file}`);
    }
    if (Number(opened.nlink) !== 1 || Number(named.nlink) !== 1) {
      throw new Error(`${label} must have exactly one hard link: ${file}`);
    }
    const inodeIdentitySupported = Number.isSafeInteger(opened.ino) && opened.ino !== 0
      && Number.isSafeInteger(named.ino) && named.ino !== 0;
    if (inodeIdentitySupported && (opened.ino !== named.ino || opened.dev !== named.dev)) {
      throw new Error(`${label} changed while it was being read: ${file}`);
    }
    const buffer = fs.readFileSync(fd);
    const finalOpened = fs.fstatSync(fd);
    let finalNamed;
    try { finalNamed = fs.lstatSync(file); }
    catch (error) {
      if (error && error.code === "ENOENT") throw new Error(`${label} changed while it was being read: ${file}`);
      throw error;
    }
    if (!finalOpened.isFile() || !finalNamed.isFile() || finalNamed.isSymbolicLink()
        || Number(finalOpened.nlink) !== 1 || Number(finalNamed.nlink) !== 1) {
      throw new Error(`${label} changed while it was being read: ${file}`);
    }
    const finalIdentitySupported = Number.isSafeInteger(finalOpened.ino) && finalOpened.ino !== 0
      && Number.isSafeInteger(finalNamed.ino) && finalNamed.ino !== 0;
    if (finalIdentitySupported && (finalOpened.ino !== finalNamed.ino || finalOpened.dev !== finalNamed.dev)) {
      throw new Error(`${label} changed while it was being read: ${file}`);
    }
    if (opened.size !== finalOpened.size || opened.mtimeMs !== finalOpened.mtimeMs || opened.ctimeMs !== finalOpened.ctimeMs) {
      throw new Error(`${label} changed while it was being read: ${file}`);
    }
    return { exists: true, file, buffer, text: buffer.toString("utf8") };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
function readJsonObjectIfExists(requestedFile, label = "JSON file") {
  const result = readRegularFileIfExists(requestedFile, label);
  if (!result.exists) return { ...result, value: null };
  let value;
  try { value = JSON.parse(result.text.replace(/^\uFEFF/, "")); }
  catch { throw new Error(`${label} contains malformed JSON: ${result.file}`); }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must contain a JSON object: ${result.file}`);
  }
  return { ...result, value };
}
function readRequestRootFileIfExists(reqDir, name, label = "request-root file") {
  return readRegularFileIfExists(requestRootFile(reqDir, name), label);
}
function readRequestRootJsonObjectIfExists(reqDir, name, label = "request-root JSON file") {
  return readJsonObjectIfExists(requestRootFile(reqDir, name), label);
}
function artifactRootIfExists(reqDir) {
  const reqRoot = requestRoot(reqDir);
  const artifacts = path.join(reqRoot, "artifacts");
  let stat;
  try { stat = fs.lstatSync(artifacts); }
  catch (error) {
    if (error && error.code === "ENOENT") return { exists: false, root: null };
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`artifacts directory must be a regular non-symlink directory: ${artifacts}`);
  }
  const real = fs.realpathSync(artifacts);
  if (path.dirname(real) !== reqRoot) throw new Error("artifacts directory escapes request directory");
  return { exists: true, root: real };
}
function readArtifactFileIfExists(reqDir, name, label = "artifact file") {
  const artifactName = safeRootName(name, `${label} filename`);
  const artifacts = artifactRootIfExists(reqDir);
  if (!artifacts.exists) return { exists: false, file: null, buffer: null, text: null };
  return readRegularFileIfExists(path.join(artifacts.root, artifactName), label);
}
function fileSnapshotsEqual(left, right) {
  if (!left || !right || typeof left.exists !== "boolean" || typeof right.exists !== "boolean") return false;
  if (left.exists !== right.exists) return false;
  if (!left.exists) return true;
  return Buffer.isBuffer(left.buffer) && Buffer.isBuffer(right.buffer) && left.buffer.equals(right.buffer);
}
function assertFileSnapshotUnchanged(requestedFile, expectedSnapshot, label = "file") {
  const current = readRegularFileIfExists(requestedFile, label);
  if (!fileSnapshotsEqual(current, expectedSnapshot)) {
    throw new Error(`${label} changed after it was read; refusing to overwrite concurrent state`);
  }
  return current;
}
function assertRequestRootFileSnapshotUnchanged(reqDir, name, expectedSnapshot, label = "request-root file") {
  return assertFileSnapshotUnchanged(requestRootFile(reqDir, name), expectedSnapshot, label);
}
function atomicWriteLockDirectory(directory) {
  const tempRoot = fs.realpathSync(os.tmpdir());
  regularDirectory(tempRoot, "temporary directory");
  const baseRequested = path.join(tempRoot, "veripilot-atomic-write-locks");
  try { fs.mkdirSync(baseRequested, { mode: 0o700 }); }
  catch (error) { if (!error || error.code !== "EEXIST") throw error; }
  regularDirectory(baseRequested, "atomic-write lock root");
  const base = fs.realpathSync(baseRequested);
  if (path.dirname(base) !== tempRoot) throw new Error("atomic-write lock root escapes the temporary directory");
  const baseStat = fs.statSync(base);
  if (typeof process.getuid === "function" && Number.isSafeInteger(baseStat.uid) && baseStat.uid !== process.getuid()) {
    throw new Error("atomic-write lock root is not owned by the current user");
  }
  const digest = crypto.createHash("sha256").update(directory).digest("hex").slice(0, 32);
  const requested = path.join(base, digest);
  try { fs.mkdirSync(requested, { mode: 0o700 }); }
  catch (error) { if (!error || error.code !== "EEXIST") throw error; }
  regularDirectory(requested, "atomic-write lock directory");
  const lockDirectory = fs.realpathSync(requested);
  if (path.dirname(lockDirectory) !== base) throw new Error("atomic-write lock directory escapes its lock root");
  const lockStat = fs.statSync(lockDirectory);
  if (typeof process.getuid === "function" && Number.isSafeInteger(lockStat.uid) && lockStat.uid !== process.getuid()) {
    throw new Error("atomic-write lock directory is not owned by the current user");
  }
  return lockDirectory;
}
function acquireDirectoryWriteLock(directory) {
  const existing = heldWriteLocks.get(directory);
  if (existing) {
    existing.depth += 1;
    return existing;
  }
  const lockDirectory = atomicWriteLockDirectory(directory);
  const reqId = `atomic-write:${crypto.createHash("sha256").update(directory).digest("hex").slice(0, 16)}`;
  const lock = projectLock.acquireLock(lockDirectory, reqId, process.pid, { leaseMs: WRITE_LOCK_LEASE_MS });
  const entry = { directory, lockDirectory, reqId, token: lock.owner_token, depth: 1 };
  heldWriteLocks.set(directory, entry);
  return entry;
}
function releaseDirectoryWriteLock(entry) {
  entry.depth -= 1;
  if (entry.depth > 0) return;
  heldWriteLocks.delete(entry.directory);
  const released = projectLock.releaseLock(entry.lockDirectory, entry.reqId, { token: entry.token });
  if (!released.released) throw new Error("atomic-write transaction lock disappeared before release");
}
function withDirectoryWriteLock(requestedDirectory, callback) {
  const requested = path.resolve(requestedDirectory);
  regularDirectory(requested, "atomic-write transaction directory");
  const directory = fs.realpathSync(requested);
  const entry = acquireDirectoryWriteLock(directory);
  try { return callback(); }
  finally { releaseDirectoryWriteLock(entry); }
}
function withRequestRootWriteLock(reqDir, callback) {
  return withDirectoryWriteLock(requestRoot(reqDir), callback);
}
function writeFileAtomicInternal(requestedFile, text, expectedSnapshot, label) {
  const requestedParent = path.resolve(path.dirname(requestedFile));
  regularDirectory(requestedParent, "atomic-write parent directory");
  const parent = fs.realpathSync(requestedParent);
  return withDirectoryWriteLock(parent, () => {
    const name = safeRootName(path.basename(requestedFile), "atomic-write filename");
    const file = path.join(parent, name);
    rejectExistingSymlink(file);
    let mode = 0o600;
    try {
      const existing = fs.lstatSync(file);
      if (!existing.isFile() || existing.isSymbolicLink()) throw new Error(`atomic-write destination must be a regular non-symlink file: ${file}`);
      mode = existing.mode & 0o777;
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    const temp = path.join(parent, `.${name}.tmp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
    let fd = null;
    try {
      fd = fs.openSync(temp, "wx", mode);
      fs.writeFileSync(fd, String(text), "utf8");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      rejectExistingSymlink(file);
      if (expectedSnapshot !== undefined) assertFileSnapshotUnchanged(file, expectedSnapshot, label);
      fs.renameSync(temp, file);
      let dirFd = null;
      try {
        dirFd = fs.openSync(parent, fs.constants.O_RDONLY);
        fs.fsyncSync(dirFd);
      } catch {}
      finally { if (dirFd !== null) fs.closeSync(dirFd); }
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
      try { fs.unlinkSync(temp); } catch {}
      throw error;
    }
    return file;
  });
}
function writeFileAtomic(requestedFile, text) {
  return writeFileAtomicInternal(requestedFile, text, undefined, "file");
}
function writeFileAtomicIfUnchanged(requestedFile, text, expectedSnapshot, label = "file") {
  return writeFileAtomicInternal(requestedFile, text, expectedSnapshot, label);
}
function writeRequestRootAtomic(reqDir, name, text) {
  return writeFileAtomic(requestRootFile(reqDir, name), text);
}
function writeRequestRootAtomicIfUnchanged(reqDir, name, text, expectedSnapshot, label = "request-root file") {
  return writeFileAtomicIfUnchanged(requestRootFile(reqDir, name), text, expectedSnapshot, label);
}
function writeRootAtomic(reqDir, name, text) {
  const file = rootFile(reqDir, name);
  return writeFileAtomic(file, text);
}
function assertSafeAppendTarget(file, fd, label = "append target") {
  const opened = fs.fstatSync(fd);
  const named = fs.lstatSync(file);
  if (!opened.isFile() || !named.isFile() || named.isSymbolicLink()) {
    throw new Error(`${label} must be a regular non-symlink file: ${file}`);
  }
  if (Number(opened.nlink) !== 1 || Number(named.nlink) !== 1) {
    throw new Error(`${label} must have exactly one hard link: ${file}`);
  }
  const inodeIdentitySupported = Number.isSafeInteger(opened.ino) && opened.ino !== 0
    && Number.isSafeInteger(named.ino) && named.ino !== 0;
  if (inodeIdentitySupported && (opened.ino !== named.ino || opened.dev !== named.dev)) {
    throw new Error(`${label} changed between path inspection and open: ${file}`);
  }
  return opened;
}
function appendFileVerified(requestedFile, text, label = "append target") {
  const requestedParent = path.resolve(path.dirname(requestedFile));
  regularDirectory(requestedParent, `${label} parent directory`);
  const parent = fs.realpathSync(requestedParent);
  const name = safeRootName(path.basename(requestedFile), `${label} filename`);
  const file = path.join(parent, name);
  rejectExistingSymlink(file);
  const flags = fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(file, flags, 0o600);
  try {
    assertSafeAppendTarget(file, fd, label);
    fs.writeSync(fd, String(text), null, "utf8");
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  return file;
}
function appendRoot(reqDir, name, text) {
  const file = rootFile(reqDir, name);
  return appendFileVerified(file, text, "artifact append target");
}

module.exports = {
  root,
  requestRoot,
  rootFile,
  requestRootFile,
  readRegularFileIfExists,
  readJsonObjectIfExists,
  readRequestRootFileIfExists,
  readRequestRootJsonObjectIfExists,
  artifactRootIfExists,
  readArtifactFileIfExists,
  fileSnapshotsEqual,
  assertFileSnapshotUnchanged,
  assertRequestRootFileSnapshotUnchanged,
  atomicWriteLockDirectory,
  withDirectoryWriteLock,
  withRequestRootWriteLock,
  rejectExistingSymlink,
  writeFileAtomic,
  writeFileAtomicIfUnchanged,
  writeRequestRootAtomic,
  writeRequestRootAtomicIfUnchanged,
  writeRootAtomic,
  assertSafeAppendTarget,
  appendFileVerified,
  appendRoot
};
