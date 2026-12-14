// One ticker for every SSE subscriber: N open streams still cost one query per project per
// tick. This code runs inside the pi-web process, so nothing may throw out of the timer.
//
// The hub is a factory plus a per-db registry: a query needs a db handle, and tests want to
// drive ticks by hand instead of waiting on a real interval.
import type { Db } from "../persistence/db.js";
import { listTimeline } from "../persistence/repos.js";
import { parseCid } from "../shared/ids.js";

/** What a stream sends. `fields`/\`version\` are absent when the event does not carry them. */
export interface StreamEvent {
  seq: number;
  project: string;
  id: number;
  kind: string;
  version?: number;
  fields?: string[];
  actor: string;
  at: string;
}

type Sink = (e: StreamEvent) => void;
interface Sub { cursor: number; sink: Sink; dead?: boolean }

export interface StreamHub {
  subscribe(projectId: string, cursor: number, sink: Sink): () => void;
  /** One pass over every subscribed project. The timer calls this; tests call it directly. */
  tick(): void;
  /** Live subscriptions. 0 means no timer is running. */
  size(): number;
}

export const TICK_MS = 500;
/** The timeline page one tick reads; a longer backlog finishes on the next tick. */
const PAGE = 1000;

export function createEventHub(db: Db): StreamHub {
  const subs = new Map<string, Set<Sub>>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const deliver = (sub: Sub, e: StreamEvent): void => {
    try {
      sub.sink(e);
    } catch (err) {
      // A dead sink is dropped rather than taking this tick, and every other stream, down.
      console.error("[kanban] event stream sink:", err instanceof Error ? err.message : err);
      sub.dead = true;
    }
  };

  const tick = (): void => {
    for (const [projectId, set] of subs) {
      if (set.size === 0) continue;
      try {
        let oldest = Number.POSITIVE_INFINITY;
        for (const sub of set) oldest = Math.min(oldest, sub.cursor);
        // Read once from the oldest cursor and let each subscriber take its suffix: the seq
        // is global and ascending, so one page serves every cursor in the set.
        const events = listTimeline(db, projectId, { sinceSeq: oldest, limit: PAGE });
        const cards: StreamEvent[] = [];
        for (const e of events) {
          if (e.entityType !== "card" || !e.kind.startsWith("card.") || typeof e.seq !== "number") continue;
          let id: number;
          try { id = parseCid(e.entityId).id; } catch { continue; }
          const p = (e.payload ?? {}) as Record<string, unknown>;
          cards.push({
            seq: e.seq, project: projectId, id, kind: e.kind, actor: e.actor, at: e.at,
            ...(typeof p.version === "number" ? { version: p.version } : {}),
            ...(Array.isArray(p.patches) ? { fields: p.patches.filter((x): x is string => typeof x === "string") } : {}),
          });
        }
        // The cursor advances over every event read, card or not: an unrelated row would
        // otherwise be re-read on every tick for the life of the stream.
        const last = events.length > 0 ? Number(events[events.length - 1]!.seq ?? oldest) : oldest;
        for (const sub of set) {
          for (const card of cards) if (card.seq > sub.cursor) deliver(sub, card);
          sub.cursor = Math.max(sub.cursor, last);
          if (sub.dead) set.delete(sub);
        }
      } catch (err) {
        console.error(`[kanban] event stream tick ${projectId}:`, err instanceof Error ? err.message : err);
      }
    }
  };

  const stop = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  return {
    tick,
    size() {
      let n = 0;
      for (const set of subs.values()) n += set.size;
      return n;
    },
    subscribe(projectId, cursor, sink) {
      let set = subs.get(projectId);
      if (!set) {
        set = new Set();
        subs.set(projectId, set);
      }
      const sub: Sub = { cursor: Math.max(0, Math.trunc(cursor)), sink };
      set.add(sub);
      if (timer === null) {
        timer = setInterval(tick, TICK_MS);
        // A pending timer would keep the process alive on shutdown, which this must never do.
        timer.unref?.();
      }
      return () => {
        const live = subs.get(projectId);
        live?.delete(sub);
        if (live && live.size === 0) subs.delete(projectId);
        if (subs.size === 0) stop();
      };
    },
  };
}

const hubs = new WeakMap<Db, StreamHub>();

/** The hub for one db handle, so a handler and a test never share an accidental global. */
export function hubFor(db: Db): StreamHub {
  let hub = hubs.get(db);
  if (!hub) {
    hub = createEventHub(db);
    hubs.set(db, hub);
  }
  return hub;
}
