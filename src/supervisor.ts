// Cross-board doing-loop supervisor.
//
// Each board's loop is its own row, so a board that runs dry (it keeps ticking, names nothing)
// must not stop the others:
// this walks every project and ticks only the ones that are running. Each tick moves the
// board's next TODO into DOING (one card per tick) and then wakes every card in DOING — level,
// not edge: a card left in DOING with no writer (a refused wake, a dead process, a restart) is
// retried on a later pass instead of sitting there until a human notices. Each card is its own
// session, so the wake log is per card.
import type { Db } from "./persistence/db.js";
import type { EntityId, ProjectId } from "./shared/ids.js";
import type { Project } from "./shared/dto.js";
import { listProjects } from "./persistence/repos.js";
import { tickProject } from "./loop-runner.js";
import type { TickProjectResult } from "./loop-runner.js";
import { wakeCardSession } from "./agent/driver.js";

export const SUPERVISOR_INTERVAL_MS = 15_000;

/** How long a DOING card with no writer waits before the supervisor wakes it again. */
export const WAKE_RETRY_MS = 5 * 60_000;

export interface LoopTickReport {
  projectId: string;
  slug: string;
  status: "running" | "halted" | "idle";
  nextCardId: EntityId | null;
  ticks: number;
  haltReason: string | null;
}

/** Injection point: tests pass a no-op so a tick never launches a real pi process. */
export type Wake = typeof wakeCardSession;

type WakeLogEntry = { at: number; busy?: boolean };
/** Keyed by wake key (`${projectId}#${cardId}`), the same key the driver uses. */
type WakeLog = Map<string, WakeLogEntry>;

const wakeLogKey = (projectId: ProjectId, cardId: EntityId): string => `${projectId}#${cardId}`;

/** Every DOING card due for a wake this pass (each at its own retry clock). */
function dueWakes(result: TickProjectResult, projectId: ProjectId, log: WakeLog, clock: number): EntityId[] {
  // A card this tick just moved is woken at once. One that was already here is woken again only
  // after WAKE_RETRY_MS, or every pass would refill pi-web's prompt queue.
  const movedId = result.moved?.id ?? null;
  const ids = [...new Set(movedId === null ? result.doingCardIds : [movedId, ...result.doingCardIds])];
  return ids.filter(cardId => {
    const seen = log.get(wakeLogKey(projectId, cardId));
    // A card whose last wake was refused as busy is due on every pass: `at` is not advanced then.
    return cardId === movedId || seen === undefined || seen.busy === true || clock - seen.at >= WAKE_RETRY_MS;
  });
}

/**
 * Deliver one wake and record it. `busy`/`in-flight` leaves the log where it was, so the next
 * pass retries the card (15s) instead of waiting WAKE_RETRY_MS: the session has a writer and the
 * card moves when that turn ends.
 */
async function wakeAndRecord(
  db: Db, project: Project, card: Parameters<Wake>[2], cardId: EntityId, wake: Wake, log: WakeLog, clock: number,
): Promise<void> {
  const key = wakeLogKey(project.projectId, cardId);
  const seen = log.get(key);
  // A board that cannot spawn (no pi on PATH, no cwd) still reports its tick.
  try {
    const out = await wake(db, project, card);
    const refused = out !== null && "refused" in out ? out.refused : undefined;
    if (refused === "busy" || refused === "in-flight") {
      if (seen?.busy !== true) console.error(`[kanban wake ${project.slug}#${cardId}] ${refused}: will retry next pass`);
      // `at` is held back: advancing it would put the busy card on the 5 minute wait and delay
      // its wake behind the very turn it is waiting for. Entering the log at all is what makes
      // the streak visible (`busy: true` above) and the next pass due.
      log.set(key, { at: seen?.at ?? clock, busy: true });
      return;
    }
    log.set(key, { at: clock });
  } catch {
    // An unexpected throw is not a reason to hammer pi-web on every pass: wait out the clock.
    log.set(key, { at: clock });
  }
}

/** One pass over every board. Moves loop_state, the timeline and (via wake) each due DOING card. */
export async function tickAllLoops(
  db: Db,
  now: string = new Date().toISOString(),
  wake: Wake = wakeCardSession,
  log: WakeLog = new Map(),
): Promise<LoopTickReport[]> {
  const out: LoopTickReport[] = [];
  const clock = Date.parse(now) || Date.now();
  const pending: Promise<void>[] = [];
  for (const project of listProjects(db)) {
    // One board throwing (SQLITE_BUSY, a row that will not parse) must not eat the other
    // boards' tick in this pass. Its row stays `running`, so the next pass just retries it.
    try {
      const result = tickProject(db, project.projectId, now, "supervisor");
      if (!result) continue; // not running, or the project vanished between the two reads
      // Wake in parallel: pi-web takes up to 30s, and cards (or boards) must not queue.
      for (const cardId of dueWakes(result, project.projectId, log, clock)) {
        const card = result.moved?.id === cardId ? result.moved : { id: cardId };
        pending.push(wakeAndRecord(db, project, card as Parameters<Wake>[2], cardId, wake, log, clock));
      }
      out.push({
        projectId: project.projectId, slug: project.slug, status: result.loop.status,
        nextCardId: result.nextCardId, ticks: result.loop.ticks, haltReason: result.loop.haltReason,
      });
    } catch {
      // Retried next pass. The loop row is left as it was, which is the truth: we do not know.
    }
  }
  await Promise.allSettled(pending);
  return out;
}

export interface Supervisor {
  /** Tick every running loop once, right now. */
  tickOnce: (now?: string) => Promise<LoopTickReport[]>;
  /** Re-arm the timer, e.g. after the saved interval changes. */
  restart: (ms: number) => void;
  stop: () => void;
  intervalMs: number;
}

export interface SupervisorOptions {
  intervalMs?: number;
  /** Test seam: replaced by startServer callers only. */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (h: unknown) => void;
  tickOnce?: (now?: string) => Promise<LoopTickReport[]>;
  /** Test seam: the heartbeat must not launch a real pi process in tests. */
  wake?: Wake;
}

/**
 * A timer over tickAllLoops. Errors are swallowed per pass: one bad board must not kill the
 * heartbeat, and a supervisor that throws inside setInterval would take the process with it.
 * A pass that runs longer than the interval is not started twice: `inFlight` drops the overlap.
 */
export function startSupervisor(db: Db, opts: SupervisorOptions = {}): Supervisor {
  const set = opts.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clear = opts.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>));
  const log: WakeLog = new Map();
  const tickOnce = opts.tickOnce ?? ((now?: string) => tickAllLoops(db, now, opts.wake, log));
  let inFlight = false;
  let handle: unknown;
  let intervalMs = 0;
  const safeTick = async (now?: string): Promise<LoopTickReport[]> => {
    if (inFlight) return [];
    inFlight = true;
    try { return await tickOnce(now); } catch { return []; } finally { inFlight = false; }
  };
  const arm = (ms: number): void => {
    if (handle !== undefined) clear(handle);
    intervalMs = ms;
    handle = set(() => { void safeTick(); }, ms);
    // A supervisor must never hold the process open by itself (tests close the DB first).
    (handle as { unref?: () => void }).unref?.();
  };
  arm(opts.intervalMs ?? SUPERVISOR_INTERVAL_MS);
  return {
    tickOnce: safeTick,
    restart: (ms: number): void => { arm(ms); },
    stop: (): void => { if (handle !== undefined) clear(handle); },
    get intervalMs(): number { return intervalMs; },
  };
}
