import "./_load.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const P = await import("../../src/persistence/index.ts");
const R = await import("../../src/persistence/repos.ts");
const { createEventHub } = await import("../../src/api/stream.ts");

function freshDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-stream-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  P.migrate(db);
  t.after(() => { P.closeDb(db); rmSync(dir, { recursive: true, force: true }); });
  R.createProject(db, { slug: "p" });
  return db;
}

const maxSeq = (db) => (R.listTimeline(db, "p", { limit: 1000 }).at(-1)?.seq ?? 0);

test("a tick pushes card events only, with the card id parsed out of the composite id", (t) => {
  const db = freshDb(t);
  const card = R.createCard(db, { projectId: "p", columnId: "todo", title: "c" });
  R.appendTimeline(db, { projectId: "p", entityType: "project", entityId: "p", kind: "project.updated", actor: "ui", payload: {} });
  const hub = createEventHub(db);
  const got = [];
  const off = hub.subscribe("p", 0, (e) => got.push(e));

  hub.tick();

  assert.equal(got.length, 1, "the project event is not a card event");
  assert.equal(got[0].id, card.id);
  assert.equal(got[0].project, "p");
  assert.equal(got[0].kind, "card.created");
  assert.equal(got[0].version, 1);
  assert.equal(typeof got[0].seq, "number");
  assert.equal("fields" in got[0], false, "card.created carries no patches");
  off();
  assert.equal(hub.size(), 0);
});

test("the cursor advances: an event is delivered once, and a fresh cursor sees no backlog", (t) => {
  const db = freshDb(t);
  const card = R.createCard(db, { projectId: "p", columnId: "todo", title: "c" });
  const hub = createEventHub(db);
  const got = [];
  hub.subscribe("p", maxSeq(db), (e) => got.push(e));

  hub.tick();
  assert.equal(got.length, 0, "a cursor at the head is not a backlog");

  R.updateCard(db, "p", card.id, { labels: ["pass"], body: "ok" }, { actor: "ui" });
  hub.tick();
  hub.tick();

  assert.equal(got.length, 1, "two ticks, one delivery");
  assert.equal(got[0].kind, "card.updated");
  assert.equal(got[0].version, 2);
  assert.deepEqual(got[0].fields.sort(), ["body", "labels"]);
});

test("two subscribers share one query and each gets its own suffix", (t) => {
  const db = freshDb(t);
  const hub = createEventHub(db);
  const all = [];
  const tail = [];
  const head = maxSeq(db);
  hub.subscribe("p", 0, (e) => all.push(e));

  R.createCard(db, { projectId: "p", columnId: "todo", title: "a" });
  hub.subscribe("p", maxSeq(db), (e) => tail.push(e));
  R.createCard(db, { projectId: "p", columnId: "todo", title: "b" });
  hub.tick();

  assert.equal(all.length, 2, "the since-0 subscriber gets both");
  assert.equal(tail.length, 1, "the late subscriber gets only the newer one");
  assert.equal(tail[0].seq > head, true);
});

test("a throwing sink is dropped without stopping the others", (t) => {
  const db = freshDb(t);
  const hub = createEventHub(db);
  const errors = [];
  const realError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  t.after(() => { console.error = realError; });

  const got = [];
  hub.subscribe("p", 0, () => { throw new Error("dead stream"); });
  hub.subscribe("p", 0, (e) => got.push(e));
  R.createCard(db, { projectId: "p", columnId: "todo", title: "c" });
  hub.tick();
  hub.tick();

  assert.equal(got.length, 1);
  assert.equal(hub.size(), 1, "the dead sink is gone");
  assert.match(errors.join("\n"), /dead stream/);
});

test("a failing query does not escape the tick", (t) => {
  const db = freshDb(t);
  const hub = createEventHub(db);
  const errors = [];
  const realError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  t.after(() => { console.error = realError; });

  hub.subscribe("p", 0, () => { throw new Error("unused"); });
  db.close();
  assert.doesNotThrow(() => hub.tick());
  assert.match(errors.join("\n"), /tick/);
});
