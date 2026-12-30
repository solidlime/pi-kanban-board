// Session lock: at most one writer per pi session JSONL. HOME is a temp dir, so the real
// ~/.pi/kanban is never touched, and pi-web is never called: the socket is pointed at port 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import "./_load.mjs";

const { acquireSessionLock, resolvePiWebUrl, resetPiWebDiscovery } = await import("../../src/agent/session-lock.ts");

/** A throwaway HOME plus the session folder a board's cwd would name. */
function sandbox(t) {
  const home = mkdtempSync(path.join(tmpdir(), "kb-lock-"));
  const before = process.env.HOME;
  process.env.HOME = home; // os.homedir() reads HOME on POSIX
  // Nothing here may talk to a real pi-web: port 1 refuses instantly, so the mtime fallback runs.
  const beforeUrl = process.env.KANBAN_PIWEB_URL;
  process.env.KANBAN_PIWEB_URL = "http://127.0.0.1:1";
  t.after(() => {
    if (before === undefined) delete process.env.HOME;
    else process.env.HOME = before;
    if (beforeUrl === undefined) delete process.env.KANBAN_PIWEB_URL;
    else process.env.KANBAN_PIWEB_URL = beforeUrl;
  });
  const sessionDir = path.join(home, "sessions");
  mkdirSync(sessionDir, { recursive: true });
  const lockPath = (sessionId) => path.join(home, ".pi", "kanban", "locks", `${sessionId}.lock`);
  return { home, sessionDir, lockPath };
}

/** A fetch that answers /api/agent/running with the given ids, and counts its calls. */
function fakePiWeb(runningSessionIds) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => ({ runningSessionIds, subagentsActiveSessionIds: [], awaitingInputSessionIds: [] }) };
  };
  return { calls, fetch };
}

test("同じ sessionId の 2 回目は null（生きている持ち主がいる）", async (t) => {
  const { sessionDir, lockPath } = sandbox(t);
  const first = await acquireSessionLock("sid-taken", sessionDir);
  assert.ok(first, "the first acquire wins");
  assert.equal(await acquireSessionLock("sid-taken", sessionDir), null, "the second is refused");
  assert.equal(Number(readFileSync(lockPath("sid-taken"), "utf8")), process.pid, "the lock names the owner");
});

test("release の後は同じ sessionId をもう一度取れる", async (t) => {
  const { sessionDir } = sandbox(t);
  const first = await acquireSessionLock("sid-release", sessionDir);
  assert.ok(first);
  first.release();
  const second = await acquireSessionLock("sid-release", sessionDir);
  assert.ok(second, "a released lock is free again");
  second.release();
});

test("死んだ pid のロックは奪う", async (t) => {
  const { sessionDir, lockPath } = sandbox(t);
  mkdirSync(path.dirname(lockPath("sid-dead")), { recursive: true });
  writeFileSync(lockPath("sid-dead"), String(process.pid + 999999));
  const lock = await acquireSessionLock("sid-dead", sessionDir);
  assert.ok(lock, "a lock whose owner is gone does not block a wake");
  assert.equal(Number(readFileSync(lockPath("sid-dead"), "utf8")), process.pid, "the new owner is written in");
});

test("直近に書かれた JSONL があれば null（見えない書き手が居る）", async (t) => {
  const { sessionDir } = sandbox(t);
  writeFileSync(path.join(sessionDir, "sid-live.jsonl"), '{"type":"message"}\n');
  assert.equal(await acquireSessionLock("sid-live", sessionDir), null);
});

test("古い JSONL は止めない（新規セッションは素通し）", async (t) => {
  const { sessionDir } = sandbox(t);
  const file = path.join(sessionDir, "sid-old.jsonl");
  writeFileSync(file, '{"type":"message"}\n');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(file, old, old);
  const lock = await acquireSessionLock("sid-old", sessionDir);
  assert.ok(lock, "a session nobody has written to for an hour is free");
  lock.release();
  const fresh = await acquireSessionLock("sid-none", sessionDir);
  assert.ok(fresh, "no JSONL at all is a brand new session");
  fresh.release();
});

test("pi-web が not running と言っても直近の JSONL は止める（管理外の書き手）", async (t) => {
  const { sessionDir } = sandbox(t);
  // The list only covers sessions pi-web started; a `pi` a user runs elsewhere writes the same
  // JSONL and is not on it.
  writeFileSync(path.join(sessionDir, "sid-unlisted.jsonl"), '{"type":"message"}\n');
  const piweb = fakePiWeb([]);
  assert.equal(await acquireSessionLock("sid-unlisted", sessionDir, { fetch: piweb.fetch }), null,
    "not running is no proof nobody is writing");
  assert.deepEqual(piweb.calls, ["http://127.0.0.1:1/api/agent/running"]);

  const file = path.join(sessionDir, "sid-stale-unlisted.jsonl");
  writeFileSync(file, '{"type":"message"}\n');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(file, old, old);
  const lock = await acquireSessionLock("sid-stale-unlisted", sessionDir, { fetch: piweb.fetch });
  assert.ok(lock, "an hour-old JSONL does not block");
  lock.release();
});

test("pi-web の runningSessionIds に居たら null（mtime に関係なく）", async (t) => {
  const { sessionDir } = sandbox(t);
  const piweb = fakePiWeb(["sid-piweb"]);
  const taken = await acquireSessionLock("sid-piweb", sessionDir, { fetch: piweb.fetch });
  assert.equal(taken, null);
  assert.deepEqual(piweb.calls, ["http://127.0.0.1:1/api/agent/running"], "one query to the one endpoint, nothing else");

  const free = await acquireSessionLock("sid-other", sessionDir, { fetch: piweb.fetch });
  assert.ok(free, "a session pi-web is not running is free when the JSONL is quiet");
  free.release();
});

test("pi-web が落ちていれば mtime フォールバックだけが止める", async (t) => {
  const { sessionDir } = sandbox(t);
  writeFileSync(path.join(sessionDir, "sid-quiet.jsonl"), '{"type":"message"}\n');
  const down = async () => { throw new Error("ECONNREFUSED"); };
  assert.equal(await acquireSessionLock("sid-quiet", sessionDir, { fetch: down }), null, "fresh JSONL still blocks");
  const dead = async () => ({ ok: false, status: 502, json: async () => ({}) });
  assert.ok(await acquireSessionLock("sid-never-seen", sessionDir, { fetch: dead }), "no JSONL means a new session");
});

/** A live process whose pid is not ours, so "is the owner alive" is answered by the child. */
async function spareChild(t) {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3000)"], { stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch { /* already gone */ } });
  await once(child, "spawn");
  return child;
}

test("bind は持ち主を子の pid に書き換え、子が死ぬまでロックは奪えない", async (t) => {
  const { sessionDir, lockPath } = sandbox(t);
  const lock = await acquireSessionLock("sid-bind", sessionDir);
  assert.ok(lock);
  assert.equal(Number(readFileSync(lockPath("sid-bind"), "utf8")), process.pid, "a placeholder owner is us");

  const child = await spareChild(t);
  lock.bind(child.pid);

  assert.equal(Number(readFileSync(lockPath("sid-bind"), "utf8")), child.pid, "the orphan owns the JSONL, not us");
  assert.equal(await acquireSessionLock("sid-bind", sessionDir), null,
    "a dead parent pid must not free a lock the child is still holding");

  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  const taken = await acquireSessionLock("sid-bind", sessionDir);
  assert.ok(taken, "once the child is gone the lock is debris again");
  taken.release();
});

test("bind 後の release は子のものであるときだけ消す", async (t) => {
  const { sessionDir, lockPath } = sandbox(t);
  const lock = await acquireSessionLock("sid-bind-release", sessionDir);
  assert.ok(lock);
  const child = await spareChild(t);
  lock.bind(child.pid);

  // A later wake took the lock over before our exited child was noticed.
  writeFileSync(lockPath("sid-bind-release"), String(process.pid));
  lock.release();
  assert.equal(existsSync(lockPath("sid-bind-release")), true, "release never deletes a lock someone else rewrote");

  writeFileSync(lockPath("sid-bind-release"), String(child.pid));
  lock.release();
  assert.equal(existsSync(lockPath("sid-bind-release")), false, "it does delete the lock it bound to");
});

/** Discovery: pi-web's run records name the port it actually got (7950x: 30141, not 8787). */
function discoverySandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "kb-run-"));
  const beforeUrl = process.env.KANBAN_PIWEB_URL;
  delete process.env.KANBAN_PIWEB_URL;
  resetPiWebDiscovery();
  t.after(() => {
    if (beforeUrl === undefined) delete process.env.KANBAN_PIWEB_URL;
    else process.env.KANBAN_PIWEB_URL = beforeUrl;
    resetPiWebDiscovery();
  });
  return dir;
}

test("resolvePiWebUrl: 走っている pi-web の run record から URL を拾う", async (t) => {
  const dir = discoverySandbox(t);
  writeFileSync(path.join(dir, "82940.json"), JSON.stringify({ port: 30141, url: "http://127.0.0.1:30141/" }));
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith("http://127.0.0.1:30141/")) return { ok: true, status: 200, json: async () => ({}) };
    throw new Error("ECONNREFUSED");
  };
  assert.equal(await resolvePiWebUrl(undefined, fetch, dir), "http://127.0.0.1:30141");
  assert.deepEqual(calls, ["http://127.0.0.1:30141/api/agent/running"], "the record beats the default port");
});

test("resolvePiWebUrl: 死んだ record は飛ばして既定ポートに落ちる", async (t) => {
  const dir = discoverySandbox(t);
  writeFileSync(path.join(dir, "1.json"), JSON.stringify({ url: "http://127.0.0.1:30141" }));
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith("http://127.0.0.1:8787/")) return { ok: true, status: 200, json: async () => ({}) };
    throw new Error("ECONNREFUSED");
  };
  assert.equal(await resolvePiWebUrl(undefined, fetch, dir), "http://127.0.0.1:8787");
  assert.deepEqual(calls, ["http://127.0.0.1:30141/api/agent/running", "http://127.0.0.1:8787/api/agent/running"]);
});

test("resolvePiWebUrl: 明示 url と環境変数は探索しない", async (t) => {
  const dir = discoverySandbox(t);
  writeFileSync(path.join(dir, "1.json"), JSON.stringify({ url: "http://127.0.0.1:30141" }));
  const calls = [];
  const fetch = async (url) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => ({}) }; };
  assert.equal(await resolvePiWebUrl("http://127.0.0.1:9001", fetch, dir), "http://127.0.0.1:9001");
  process.env.KANBAN_PIWEB_URL = "http://127.0.0.1:9002";
  assert.equal(await resolvePiWebUrl(undefined, fetch, dir), "http://127.0.0.1:9002");
  assert.deepEqual(calls, [], "no probe when the url is already known");
});

test("resolvePiWebUrl: PI_CODING_AGENT_DIR の pi-web-run も見る", async (t) => {
  const dir = discoverySandbox(t);
  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
  });
  mkdirSync(path.join(dir, "pi-web-run"), { recursive: true });
  writeFileSync(path.join(dir, "pi-web-run", "77.json"), JSON.stringify({ url: "http://127.0.0.1:30141" }));
  const fetch = async (url) => {
    if (String(url).startsWith("http://127.0.0.1:30141/")) return { ok: true, status: 200, json: async () => ({}) };
    throw new Error("ECONNREFUSED");
  };
  assert.equal(await resolvePiWebUrl(undefined, fetch), "http://127.0.0.1:30141");
});
