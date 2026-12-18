// Schema v1 for v2 (see docs/REWRITE_V2_PLAN.md §2). Migrations are ordered and
// applied inside a transaction; the applied version lives in kv_meta.schema_version.
import type { Db } from "./db.js";
import { all, one, run, withTx } from "./db.js";
import { metaVerdict, replaceLabelsVerdict, verdictOfLabels, withMetaVerdict } from "../core/verdict.js";

export interface Migration { version: number; name: string; up: (db: Db) => void }

const V1 = `
CREATE TABLE kv_meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

CREATE TABLE project (
  project_id   TEXT PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- Project-local id sequencing. One row per (project, entity kind) holding the last id
-- issued; bumped inside the same tx that inserts the entity, so a rollback rolls the id
-- back too. Ids are gapless per project and never global.
CREATE TABLE counters (
  project_id TEXT NOT NULL,
  name       TEXT NOT NULL,
  next       INTEGER NOT NULL,
  PRIMARY KEY (project_id, name),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE
);

CREATE TABLE column_def (
  project_id TEXT NOT NULL,
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('todo','doing','done','custom')),
  ord        INTEGER NOT NULL,
  wip_limit  INTEGER,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE
);
CREATE INDEX idx_column_ord ON column_def (project_id, ord);

CREATE TABLE card (
  project_id     TEXT NOT NULL,
  id             INTEGER NOT NULL,
  column_id      TEXT NOT NULL,
  title          TEXT NOT NULL,
  body           TEXT NOT NULL DEFAULT '',
  priority       INTEGER NOT NULL DEFAULT 0,
  owner          TEXT,
  due            TEXT,
  estimate       REAL,
  blocked_reason TEXT,
  labels_json    TEXT NOT NULL DEFAULT '[]',
  session_id     TEXT,
  commit_sha     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  moved_at       TEXT NOT NULL,
  closed_at      TEXT,
  version        INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, column_id) REFERENCES column_def(project_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_card_column ON card (project_id, column_id, priority DESC, id);
CREATE INDEX idx_card_updated ON card (project_id, updated_at, id);

CREATE TABLE dependency (
  project_id TEXT NOT NULL,
  from_card  INTEGER NOT NULL,
  to_card    INTEGER NOT NULL,
  type       TEXT NOT NULL DEFAULT 'blocks',
  PRIMARY KEY (project_id, from_card, to_card, type),
  FOREIGN KEY (project_id, from_card) REFERENCES card(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, to_card) REFERENCES card(project_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_dependency_to ON dependency (project_id, to_card);

CREATE TABLE deliverable (
  project_id TEXT NOT NULL,
  id         INTEGER NOT NULL,
  card_id    INTEGER,
  title      TEXT NOT NULL DEFAULT '',
  ref        TEXT NOT NULL DEFAULT '',
  kind       TEXT NOT NULL DEFAULT 'note',
  meta_json  TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, card_id) REFERENCES card(project_id, id) ON DELETE SET NULL
);

CREATE TABLE attachment (
  project_id     TEXT NOT NULL,
  id             INTEGER NOT NULL,
  card_id        INTEGER,
  deliverable_id INTEGER,
  storage_key    TEXT NOT NULL,
  safe_name      TEXT NOT NULL,
  mime           TEXT NOT NULL DEFAULT 'application/octet-stream',
  size           INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, card_id) REFERENCES card(project_id, id) ON DELETE SET NULL,
  FOREIGN KEY (project_id, deliverable_id) REFERENCES deliverable(project_id, id) ON DELETE SET NULL
);
CREATE INDEX idx_attachment_card ON attachment (project_id, card_id);
CREATE INDEX idx_attachment_deliv ON attachment (project_id, deliverable_id);

-- Append-only: no FK to project (a project delete must not rewrite history) and
-- UPDATE/DELETE are rejected by triggers below.
CREATE TABLE timeline_event (
  project_id  TEXT NOT NULL,
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  kind        TEXT NOT NULL,
  actor       TEXT NOT NULL DEFAULT 'system',
  payload_json TEXT NOT NULL DEFAULT '{}',
  at          TEXT NOT NULL
);
CREATE INDEX idx_timeline_project ON timeline_event (project_id, seq);
CREATE INDEX idx_timeline_entity ON timeline_event (project_id, entity_type, entity_id, seq);

CREATE TRIGGER timeline_event_no_update BEFORE UPDATE ON timeline_event
BEGIN SELECT RAISE(ABORT, 'timeline_event is append-only'); END;
CREATE TRIGGER timeline_event_no_delete BEFORE DELETE ON timeline_event
BEGIN SELECT RAISE(ABORT, 'timeline_event is append-only'); END;

CREATE TABLE saved_view (
  project_id TEXT NOT NULL,
  id         INTEGER NOT NULL,
  name       TEXT NOT NULL,
  query_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE
);
`;

// v2 adds what the first cut left as schema-only or missing: a card reference path, the
// template/loop tables, and a unique view name per board. `ALTER TABLE` is inside the
// migration tx like everything else (SQLite allows it; a failure rolls the whole version back).
const V2 = `
ALTER TABLE card ADD COLUMN ref TEXT;

CREATE TABLE card_template (
  project_id  TEXT NOT NULL,
  id          INTEGER NOT NULL,
  name        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  column_id   TEXT,
  priority    INTEGER NOT NULL DEFAULT 0,
  labels_json TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE
);

-- One row per project. No executor lives here: this is the observable half of the loop.
CREATE TABLE loop_state (
  project_id   TEXT PRIMARY KEY,
  status       TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','running','halted')),
  mode         TEXT NOT NULL DEFAULT 'suggest' CHECK (mode IN ('suggest','off')),
  started_at   TEXT,
  halted_at    TEXT,
  halt_reason  TEXT,
  last_tick_at TEXT,
  ticks        INTEGER NOT NULL DEFAULT 0,
  next_card_id INTEGER,
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_saved_view_name ON saved_view (project_id, name);
`;

// v3 adds the daemon lock (A6): one row per (project, resource), no history. Expiry is a
// plain timestamp — a crashed holder is reclaimed by whoever reads next, not by a sweeper.
const V3 = `
CREATE TABLE card_lock (
  project_id TEXT NOT NULL,
  resource   TEXT NOT NULL,
  owner      TEXT NOT NULL,
  at         TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (project_id, resource),
  FOREIGN KEY (project_id) REFERENCES project(project_id) ON DELETE CASCADE
);
CREATE INDEX idx_lock_expiry ON card_lock (project_id, expires_at);
`;

// v4 makes running the default: a board is born started, and the two reasons the loop used to
// halt itself are undone. An explicit stop (or any other reason someone typed) is left alone:
// the row is the record of who stopped it and why. A budget halt comes back running with its
// ticks still at the cap, so raising maxLoops is what restarts it — the halt was not a lie.
const V4 = `
UPDATE loop_state SET status = 'running', halted_at = NULL, halt_reason = NULL
WHERE status = 'halted' AND halt_reason IN ('ready なカードが無い', 'maxLoops に達した');

UPDATE loop_state SET status = 'running', halted_at = NULL, halt_reason = NULL
WHERE status = 'idle';
`;

// v5 gives every card a handover memo, separate from its body. Existing rows start empty.
const V5 = `
ALTER TABLE card ADD COLUMN handover TEXT NOT NULL DEFAULT '';
`;

// v6 auto-archives deliverables whose verdict is abort: a manual (or later) archive flag
// is left alone, only rows with no archived key at all are lifted.
const V6 = `
UPDATE deliverable SET meta_json = json_set(meta_json, '$.archived', json('true'))
WHERE json_extract(meta_json, '$.verdict') = 'abort'
  AND json_type(meta_json, '$.archived') IS NULL;
`;

// v9 makes the review comment per deliverable: card.body was one comment shared by every
// version, so snapshot it into meta.userComment for linked deliverables; an orphan's
// meta.comment was shown as the user's comment, so move it to meta.userComment and drop it.
const V9 = `
UPDATE deliverable
SET meta_json = json_set(meta_json, '$.userComment', (
  SELECT c.body FROM card c WHERE c.project_id = deliverable.project_id AND c.id = deliverable.card_id
))
WHERE card_id IS NOT NULL
  AND json_extract(meta_json, '$.userComment') IS NULL
  AND EXISTS (
    SELECT 1 FROM card c
    WHERE c.project_id = deliverable.project_id AND c.id = deliverable.card_id AND trim(c.body) <> ''
  );

UPDATE deliverable
SET meta_json = json_remove(json_set(meta_json, '$.userComment', json_extract(meta_json, '$.comment')), '$.comment')
WHERE card_id IS NULL
  AND json_extract(meta_json, '$.userComment') IS NULL
  AND json_type(meta_json, '$.comment') = 'text'
  AND trim(json_extract(meta_json, '$.comment')) <> '';
`;

// v7 makes the card's verdict label the single truth: deliverables linked to a card follow it.
// A card with no verdict label adopts the newest deliverable's meta.verdict. No version/updated_at
// bump and no timeline event — this is a repair of divergent rows, not a user edit.
function upV7(db: Db): void {
  const parseObj = (raw: string): Record<string, unknown> => {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
    } catch { return {}; }
  };
  const parseLabels = (raw: string): string[] => {
    try {
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  };
  const cards = all<{ project_id: string; id: number; labels_json: string }>(db,
    "SELECT project_id, id, labels_json FROM card ORDER BY project_id, id");
  for (const c of cards) {
    const delivs = all<{ id: number; meta_json: string }>(db,
      "SELECT id, meta_json FROM deliverable WHERE project_id = ? AND card_id = ? ORDER BY id ASC", c.project_id, c.id);
    if (delivs.length === 0) continue;
    const labels = parseLabels(c.labels_json);
    const labelsV = verdictOfLabels(labels);
    const newest = delivs[delivs.length - 1];
    const truth = labelsV ?? metaVerdict(parseObj(newest.meta_json));
    if (labelsV === null && truth !== null) {
      run(db, "UPDATE card SET labels_json = ? WHERE project_id = ? AND id = ?",
        JSON.stringify(replaceLabelsVerdict(labels, truth)), c.project_id, c.id);
    }
    for (const d of delivs) {
      const meta = parseObj(d.meta_json);
      const nextMeta = withMetaVerdict(meta, truth);
      if (JSON.stringify(nextMeta) === JSON.stringify(meta)) continue;
      run(db, "UPDATE deliverable SET meta_json = ? WHERE project_id = ? AND id = ?",
        JSON.stringify(nextMeta), c.project_id, d.id);
    }
  }
}

// v8 makes "all deliverables archived" a completion: a card in todo/doing whose linked
// deliverables are all archived (and whose verdict is not abort) moves to the done column.
// Like v7 this is a repair, not a user edit: no timeline event.
function upV8(db: Db): void {
  const parseObj = (raw: string): Record<string, unknown> => {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
    } catch { return {}; }
  };
  const parseLabels = (raw: string): string[] => {
    try {
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  };
  const at = new Date().toISOString();
  const cards = all<{ project_id: string; id: number; kind: string; labels_json: string }>(db,
    "SELECT c.project_id AS project_id, c.id AS id, col.kind AS kind, c.labels_json AS labels_json " +
    "FROM card c JOIN column_def col ON col.project_id = c.project_id AND col.id = c.column_id " +
    "ORDER BY c.project_id, c.id");
  const doneCols = new Map<string, string>();
  for (const c of cards) {
    if (c.kind !== "todo" && c.kind !== "doing") continue;
    if (verdictOfLabels(parseLabels(c.labels_json)) === "abort") continue;
    const delivs = all<{ meta_json: string }>(db,
      "SELECT meta_json FROM deliverable WHERE project_id = ? AND card_id = ?", c.project_id, c.id);
    if (delivs.length === 0) continue;
    if (!delivs.every(d => parseObj(d.meta_json).archived === true)) continue;
    let doneId = doneCols.get(c.project_id);
    if (doneId === undefined) {
      const done = one<{ id: string }>(db,
        "SELECT id FROM column_def WHERE project_id = ? AND kind = 'done' ORDER BY ord ASC, id ASC LIMIT 1", c.project_id);
      if (!done) continue;
      doneId = done.id;
      doneCols.set(c.project_id, doneId);
    }
    run(db, "UPDATE card SET column_id = ?, moved_at = ?, updated_at = ?, closed_at = ?, version = version + 1 " +
      "WHERE project_id = ? AND id = ?", doneId, at, at, at, c.project_id, c.id);
  }
}

export const MIGRATIONS: Migration[] = [
  { version: 1, name: "v1-schema", up: (db) => { db.exec(V1); } },
  { version: 2, name: "v2-extras", up: (db) => { db.exec(V2); } },
  { version: 3, name: "v3-locks", up: (db) => { db.exec(V3); } },
  { version: 4, name: "v4-running-default", up: (db) => { db.exec(V4); } },
  { version: 5, name: "v5-card-handover", up: (db) => { db.exec(V5); } },
  { version: 6, name: "v6-abort-auto-archive", up: (db) => { db.exec(V6); } },
  { version: 7, name: "v7-verdict-sync", up: upV7 },
  { version: 8, name: "v8-archive-done", up: upV8 },
  { version: 9, name: "v9-deliverable-user-comment", up: (db) => { db.exec(V9); } },
];

export const SCHEMA_VERSION_KEY = "schema_version";
export const LATEST_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

/** Applied version (0 = never migrated). */
export function schemaVersion(db: Db): number {
  // A brand new file has no kv_meta yet; that is version 0, not an error.
  if (!tableExists(db, "kv_meta")) return 0;
  const row = one<{ v: string }>(db, "SELECT v FROM kv_meta WHERE k = ?", SCHEMA_VERSION_KEY);
  return row ? Number(row.v) : 0;
}

export function tableExists(db: Db, name: string): boolean {
  return one(db, "SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", name) !== undefined;
}

/** Apply every pending migration in its own tx; safe to call on every open. */
export function migrate(db: Db, target: number = LATEST_SCHEMA_VERSION): { from: number; to: number; applied: number[] } {
  const from = schemaVersion(db);
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (m.version <= from) continue;
    if (m.version > target) break;
    withTx(db, () => {
      m.up(db);
      run(db, "INSERT INTO kv_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", SCHEMA_VERSION_KEY, String(m.version));
      applied.push(m.version);
    });
  }
  return { from, to: schemaVersion(db), applied };
}

/** Columns present on a table — handy for drift checks in tests. */
export function columnsOf(db: Db, table: string): string[] {
  return all<{ name: string }>(db, `PRAGMA table_info(${table})`).map(r => r.name);
}
