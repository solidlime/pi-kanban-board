// v8: 全成果物がアーカイブ済みの todo/doing カードを done へ移行する（timeline は出さない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

test("migration 8: 全アーカイブの todo/doing カードだけを done へ移す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-mig8-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  P.migrate(db, 7);
  const project = P.createProject(db, { slug: "legacy-archive" });
  const pid = project.projectId;
  P.createColumn(db, { projectId: pid, id: "custom", name: "CUSTOM", kind: "custom" });
  const mkCard = (title, columnId, labels = []) => P.createCard(db, { projectId: pid, columnId, title, labels });
  const cardTodo = mkCard("todo", "todo");
  const cardDoing = mkCard("doing", "doing");
  const cardPartial = mkCard("partial", "todo");
  const cardAbort = mkCard("abort", "todo", ["abort"]);
  const cardNoDeliv = mkCard("none", "todo");
  const cardDone = mkCard("done", "done");
  const cardCustom = mkCard("custom", "custom");
  const ts = "2026-01-01T00:00:00.000Z";
  const addDeliv = (id, cardId, meta) => P.run(db,
    "INSERT INTO deliverable (project_id, id, card_id, title, ref, kind, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'note', ?, ?, ?)",
    pid, id, cardId, "d" + id, JSON.stringify(meta), ts, ts);

  addDeliv(1, cardTodo.id, { archived: true });
  addDeliv(2, cardTodo.id, { archived: true, verdict: "pass" });
  addDeliv(3, cardDoing.id, { archived: true });
  addDeliv(4, cardPartial.id, { archived: true });
  addDeliv(5, cardPartial.id, { archived: false });
  addDeliv(6, cardAbort.id, { archived: true, verdict: "abort" });
  addDeliv(7, cardDone.id, { archived: true });
  addDeliv(8, cardCustom.id, { archived: true });

  const beforeDone = P.getCard(db, pid, cardDone.id);
  const beforeTodo = P.getCard(db, pid, cardTodo.id);
  const eventsBefore = db.prepare("SELECT COUNT(*) AS n FROM timeline_event").get().n;

  assert.deepEqual(P.migrate(db).applied, [8, 9], "v8 and v9 run");
  assert.equal(P.schemaVersion(db), 9);

  for (const c of [cardTodo, cardDoing]) {
    const after = P.getCard(db, pid, c.id);
    assert.equal(after.columnId, "done", c.title + " は done へ");
    assert.equal(after.version, 2, "version+1");
    assert.ok(after.closedAt, "closed_at 設定");
    assert.ok(after.movedAt, "moved_at 設定");
  }
  assert.notEqual(P.getCard(db, pid, cardTodo.id).movedAt, beforeTodo.movedAt);
  for (const c of [cardPartial, cardAbort, cardNoDeliv, cardCustom]) {
    assert.equal(P.getCard(db, pid, c.id).columnId, c.id === cardCustom.id ? "custom" : "todo", c.title + " はそのまま");
    assert.equal(P.getCard(db, pid, c.id).version, 1);
  }
  const afterDone = P.getCard(db, pid, cardDone.id);
  assert.equal(afterDone.columnId, "done");
  assert.equal(afterDone.version, beforeDone.version, "done カードは不変");
  assert.equal(afterDone.movedAt, beforeDone.movedAt, "done カードは不変");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timeline_event").get().n, eventsBefore, "timeline イベントは出さない");
  assert.deepEqual(P.migrate(db).applied, []);
});
