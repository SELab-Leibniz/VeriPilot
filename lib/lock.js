#!/usr/bin/env node
// lock.js — PROJECT_PATH 工程锁（规范: docs/workspace-spec.md §三条强制规则-3）
// 用法:
//   node lib/lock.js acquire <project-dir> <req-id>   # 已有活锁则退出 1；stale 则抢占
//   node lib/lock.js release <project-dir>
//   node lib/lock.js check <project-dir>              # 输出 free|held|stale
const fs = require("fs"), path = require("path");

const HELP = `lock.js — project lock with stale detection (owner_pid liveness)
  acquire <project-dir> <req-id> [--pid <pid>]   exit 1 if actively held by live pid (records caller ppid by default)
  release <project-dir>
  check <project-dir>              prints free|held|stale`;

function lockPath(d) { return path.join(d, ".veripilot.lock"); }
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
// 剥 BOM: 锁文件可能被 PowerShell 等带 BOM 写入
function readLock(d) { try { return JSON.parse(fs.readFileSync(lockPath(d), "utf8").replace(/^﻿/, "")); } catch { return null; } }
// owner_pid 必须是长生命周期进程: 本脚本是瞬时 node 进程, 默认记父进程(调用方 shell/会话)
function ownerPid() { const i = process.argv.indexOf("--pid"); return i >= 0 ? Number(process.argv[i+1]) : (process.ppid || process.pid); }

const [,, cmd, dir, reqId] = process.argv;
if (!cmd || cmd === "--help" || cmd === "-h") { console.log(HELP); process.exit(0); }
try {
  if (cmd === "check") {
    const l = readLock(dir);
    if (!l) console.log("free");
    else console.log(alive(l.owner_pid) ? `held by pid ${l.owner_pid} (req ${l.req_id})` : "stale");
  } else if (cmd === "acquire") {
    const l = readLock(dir);
    if (l && alive(l.owner_pid)) { console.error(`locked by live pid ${l.owner_pid} (req ${l.req_id})`); process.exit(1); }
    if (l) console.log(`stale lock (pid ${l.owner_pid} dead) -> seizing`);
    fs.writeFileSync(lockPath(dir), JSON.stringify({ owner_pid: ownerPid(), created_at: new Date().toISOString(), req_id: reqId || "unknown" }, null, 2));
    console.log("lock acquired");
  } else if (cmd === "release") {
    if (fs.existsSync(lockPath(dir))) fs.unlinkSync(lockPath(dir));
    console.log("lock released");
  } else { console.error("unknown command: " + cmd); console.log(HELP); process.exit(1); }
} catch (e) { console.error("lock.js error:", e.message); process.exit(1); }
