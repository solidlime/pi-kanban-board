// #92: timeline を最新 N 件 + kind 除外で引ける（既定は従来どおり昇順のまま）。
import "../integration/_ts-hooks.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupServer } from "../e2e/_harness.mjs";

const P = await import("../../src/persistence/index.ts");

function freshDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-tl-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  P.migrate(db);
  t.after(() => { P.closeDb(db); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return db;
}

test("listTimeline: 既定は昇順、order=desc は新しい順", (t) => {
  const db = freshDb(t);
  P.createProject(db, { slug: "tl" });
  for (let i = 0; i < 3; i++) {
    P.appendTimeline(db, { projectId: "tl", entityType: "project", entityId: "tl", kind: "loop.tick" });
  }
  const asc = P.listTimeline(db, "tl", { limit: 100 });
  assert.deepEqual(asc.map(e => e.seq), [...asc.map(e => e.seq)].sort((a, b) => a - b));
  const desc = P.listTimeline(db, "tl", { limit: 100, order: "desc" });
  assert.deepEqual(desc.map(e => e.seq), [...asc.map(e => e.seq)].sort((a, b) => b - a));
  const last2 = P.listTimeline(db, "tl", { limit: 2, order: "desc" });
  assert.equal(last2.length, 2);
  assert.equal(last2[0].seq, asc.at(-1).seq);
});

test("listTimeline: excludeKinds は一致する kind を落とす", (t) => {
  const db = freshDb(t);
  P.createProject(db, { slug: "tl" });
  P.appendTimeline(db, { projectId: "tl", entityType: "project", entityId: "tl", kind: "loop.tick" });
  P.appendTimeline(db, { projectId: "tl", entityType: "card", entityId: "tl#1", kind: "card.created" });
  const got = P.listTimeline(db, "tl", { excludeKinds: ["loop.tick"] });
  assert.equal(got.some(e => e.kind === "loop.tick"), false);
  assert.equal(got.some(e => e.kind === "card.created"), true);
  assert.deepEqual(P.listTimeline(db, "tl", { excludeKinds: [] }).map(e => e.kind), ["project.created", "loop.tick", "card.created"]);
});

test("route: order=desc と exclude、不正 order は 400", async (t) => {
  const { req } = await setupServer(t);
  await req("POST", "/api/projects", { slug: "ev" });
  await req("POST", "/api/cards", { project: "ev", columnId: "todo", title: "one" });
  const r = await req("GET", "/api/timeline?project=ev&order=desc&exclude=project.created");
  assert.equal(r.status, 200);
  const events = r.json.data.events;
  assert.ok(events.length >= 1);
  assert.equal(events.some(e => e.kind === "project.created"), false);
  const seqs = events.map(e => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => b - a));
  const bad = await req("GET", "/api/timeline?project=ev&order=sideways");
  assert.equal(bad.status, 400);
});
