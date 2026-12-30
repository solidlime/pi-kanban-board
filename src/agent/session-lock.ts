// One writer per pi session JSONL. pi appends to a session file blindly, so two processes on
// one session (pi-web's own agent loop, the supervisor, a manual wake) corrupt it. The
// authority is pi-web, which spawns sessions through its own queue and never takes this lock;
// the lock file and a recent mtime are the fallback for a board that runs without pi-web.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** The board's own kanban home keeps the locks next to the DB. */
function lockPathOf(sessionId: string): string {
  return path.join(homedir(), ".pi", "kanban", "locks", `${sessionId}.lock`);
}

/**
 * pi-web appends a record per turn, so a JSONL written inside this window has a writer we
 * cannot see as a pid (pi itself, a pi-web session). A session idle for longer is let through —
 * that is the only false negative, and pi-web's answer covers the normal case.
 */
const EXTERNAL_WRITE_WINDOW_MS = 120_000;

const PIWEB_DEFAULT_URL = "http://127.0.0.1:8787";
const PIWEB_TIMEOUT_MS = 1000;

const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/;
let warnedRemote = false;

/** The pi-web this board talks to: an explicit url, else KANBAN_PIWEB_URL, else the local port. */
export function piWebUrl(url?: string): string {
  const raw = (url ?? process.env.KANBAN_PIWEB_URL ?? PIWEB_DEFAULT_URL).replace(/\/+$/, "");
  // A remote pi-web writes on another machine: this host's JSONL mtime says nothing about it,
  // so the fallback below silently stops working. Say so once instead of missing it forever.
  if (!warnedRemote && !LOOPBACK.test(raw)) {
    warnedRemote = true;
    console.error(`[kanban] KANBAN_PIWEB_URL points at ${raw}, which is not this machine: the JSONL writer fallback cannot see its writers`);
  }
  return raw;
}

/** pi's own agent dir rule: PI_CODING_AGENT_DIR (with ~ expanded), else ~/.pi/agent. */
function agentDirOf(): string {
  const configured = process.env.PI_CODING_AGENT_DIR;
  if (!configured) return path.join(homedir(), ".pi", "agent");
  if (configured === "~") return homedir();
  if (configured.startsWith("~/") || configured.startsWith("~\\")) return path.join(homedir(), configured.slice(2));
  return configured;
}

const runDirOf = (): string => path.join(agentDirOf(), "pi-web-run");
const DISCOVER_TTL_MS = 30_000;
let discovered: { url: string; at: number } | null = null;

/** Test seam: forget the discovered url so the next call probes again. */
export function resetPiWebDiscovery(): void {
  discovered = null;
}

/** pi-web's own run records: one JSON per live launcher, with the port it listens on. */
function runRecordUrls(dir: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const rec = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as { url?: unknown };
      if (typeof rec.url === "string" && rec.url.length > 0) out.push(rec.url.replace(/\/+$/, ""));
    } catch {
      // half-written or pruned record: no url to learn here
    }
  }
  return out;
}

/**
 * The pi-web this board talks to. An explicit url or KANBAN_PIWEB_URL wins; otherwise ask the
 * run records pi-web writes (~/.pi/agent/pi-web-run/<pid>.json) which port it actually got, and
 * fall back to the default port when none answers. Probing is what proves the candidate is
 * pi-web and alive — a stale record (killed by hand) is just skipped.
 */
export async function resolvePiWebUrl(
  url?: string,
  doFetch: typeof globalThis.fetch = globalThis.fetch,
  dir: string = runDirOf(),
): Promise<string> {
  if (url !== undefined || process.env.KANBAN_PIWEB_URL !== undefined) return piWebUrl(url);
  if (discovered !== null && Date.now() - discovered.at < DISCOVER_TTL_MS) return discovered.url;
  const candidates = [...new Set([...runRecordUrls(dir), PIWEB_DEFAULT_URL])];
  for (const c of candidates) {
    try {
      const res = await doFetch(`${c}/api/agent/running`, { signal: AbortSignal.timeout(PIWEB_TIMEOUT_MS) });
      if (res.ok) {
        discovered = { url: c, at: Date.now() };
        return c;
      }
    } catch {
      // refused / timed out / not pi-web: try the next candidate
    }
  }
  return piWebUrl();
}

export interface SessionLock {
  /**
   * Hand the lock to the process that actually writes the JSONL. A spawned `pi -p` outlives us:
   * if the owner stayed our pid, our death would look like a free lock and the next wake would
   * write the same session alongside the orphan.
   */
  bind: (pid: number) => void;
  release: () => void;
}

export interface SessionLockOptions {
  /** Test seam: a unit test must not depend on a running pi-web. */
  fetch?: typeof globalThis.fetch;
  /** Defaults to KANBAN_PIWEB_URL, then the local pi-web port. */
  url?: string;
  /** Test seam for the mtime window; defaults to now. */
  now?: number;
}

/**
 * The sessions pi-web is running right now. null when pi-web could not answer (not running,
 * a timeout, anything but a 200 with the expected list) — then the local gates decide.
 */
async function runningInPiWeb(sessionId: string, opts: SessionLockOptions): Promise<boolean | null> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  try {
    const base = await resolvePiWebUrl(opts.url, doFetch);
    const res = await doFetch(`${base}/api/agent/running`, { signal: AbortSignal.timeout(PIWEB_TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = await res.json() as { runningSessionIds?: unknown };
    return Array.isArray(body.runningSessionIds) ? body.runningSessionIds.includes(sessionId) : null;
  } catch {
    return null;
  }
}

function touchedRecently(sessionId: string, sessionDir: string, now: number): boolean {
  try {
    return statSync(path.join(sessionDir, `${sessionId}.jsonl`)).mtimeMs > now - EXTERNAL_WRITE_WINDOW_MS;
  } catch {
    return false; // no JSONL yet: a session nobody has written to
  }
}

function ownerPid(lockPath: string): number | null {
  try {
    const pid = Number(readFileSync(lockPath, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** EPERM is a live process we may not signal: still an owner. */
function isAlive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** "wx" is the atomic part: exactly one caller can create the file. */
function claimSessionLock(lockPath: string, pid: number): boolean {
  let fd: number;
  try {
    fd = openSync(lockPath, "wx");
  } catch {
    return false;
  }
  try {
    writeSync(fd, String(pid));
  } finally {
    closeSync(fd);
  }
  return true;
}

/**
 * null means "somebody is already on this session" — the caller must not start a process.
 */
export async function acquireSessionLock(
  sessionId: string, sessionDir: string, opts: SessionLockOptions = {},
): Promise<SessionLock | null> {
  const running = await runningInPiWeb(sessionId, opts);
  if (running === true) return null;
  // pi-web answering "not running" is no proof nobody is: the list covers the sessions pi-web
  // started, not a `pi` a user runs elsewhere. A JSONL touched seconds ago has a writer.
  if (touchedRecently(sessionId, sessionDir, opts.now ?? Date.now())) return null;

  const lockPath = lockPathOf(sessionId);
  mkdirSync(path.dirname(lockPath), { recursive: true });
  // Our own pid is only a placeholder until a child exists; `bind` names the real writer.
  if (!claimSessionLock(lockPath, process.pid)) {
    if (isAlive(ownerPid(lockPath))) return null;
    // The owner is gone (a spawn that died, a reboot): the lock is debris, take it.
    try { unlinkSync(lockPath); } catch { return null; }
    if (!claimSessionLock(lockPath, process.pid)) return null;
  }
  let owner = process.pid;
  return {
    bind: (pid: number): void => {
      if (ownerPid(lockPath) !== owner) return; // a later owner rewrote it: not ours to steer
      writeFileSync(lockPath, String(pid));
      owner = pid;
    },
    /** Only our own lock: never delete the file a later owner wrote. */
    release: (): void => {
      if (ownerPid(lockPath) !== owner) return;
      try { unlinkSync(lockPath); } catch { /* already gone */ }
    },
  };
}
