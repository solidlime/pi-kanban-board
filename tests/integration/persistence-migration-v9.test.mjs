// v9: ユーザーのレビューコメントを版ごとの deliverable.meta.userComment へ。
// カード紐付きは card.body が非空なら全版へスナップショット、孤立は meta.comment を移す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

test("migration 9: card.body を全版の userComment へ、孤立の meta.comment は userComment へ移す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-mig9-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  P.migrate(db, 8);
  const project = P.createProject(db, { slug: "legacy-comment" });
  const pid = project.projectId;
  const card = P.createCard(db, { projectId: pid, columnId: "todo", title: "with body", body: "直してちょうだい" });
  const emptyCard = P.createCard(db, { projectId: pid, columnId: "todo", title: "empty" });
  const ts = "2026-01-01T00:00:00.000Z";
  const addDeliv = (id, cardId, meta) => P.run(db,
    "INSERT INTO deliverable (project_id, id, card_id, title, ref, kind, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'note', ?, ?, ?)",
    pid, id, cardId, "d" + id, JSON.stringify(meta), ts, ts);

  addDeliv(1, card.id, { verdict: "retake", comment: "agent memo" });
  addDeliv(2, card.id, { verdict: "final" });
  addDeliv(3, card.id, { verdict: "pass", userComment: "既存ユーザー" });
  addDeliv(4, null, { verdict: "pass", comment: "孤立メモ" });
  addDeliv(5, null, { verdict: "pass", comment: "移さない", userComment: "既存" });
  addDeliv(6, null, { verdict: "pass" });
  addDeliv(7, emptyCard.id, { verdict: "pass", comment: "空カードでもメモ" });

  const eventsBefore = db.prepare("SELECT COUNT(*) AS n FROM timeline_event").get().n;

  assert.deepEqual(P.migrate(db).applied, [9], "only v9 runs");
  assert.equal(P.schemaVersion(db), 9);

  assert.deepEqual(P.getDeliverable(db, pid, 1).meta, { verdict: "retake", comment: "agent memo", userComment: "直してちょうだい" });
  assert.deepEqual(P.getDeliverable(db, pid, 2).meta, { verdict: "final", userComment: "直してちょうだい" });
  assert.deepEqual(P.getDeliverable(db, pid, 3).meta, { verdict: "pass", userComment: "既存ユーザー" }, "既存の userComment は触らない");
  assert.deepEqual(P.getDeliverable(db, pid, 4).meta, { verdict: "pass", userComment: "孤立メモ" }, "孤立は comment を移して消す");
  assert.deepEqual(P.getDeliverable(db, pid, 5).meta, { verdict: "pass", comment: "移さない", userComment: "既存" }, "既存の userComment がある孤立は触らない");
  assert.deepEqual(P.getDeliverable(db, pid, 6).meta, { verdict: "pass" }, "コメントの無い孤立は触らない");
  assert.deepEqual(P.getDeliverable(db, pid, 7).meta, { verdict: "pass", comment: "空カードでもメモ" }, "body が空のカードは触らない");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timeline_event").get().n, eventsBefore, "timeline イベントは出さない");
  assert.deepEqual(P.migrate(db).applied, []);
});
