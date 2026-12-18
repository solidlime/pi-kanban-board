// v6: 中止(abort) 判定の成果物を自動アーカイブへ移行する。未設定の行だけが対象で、
// 明示 archived:false の行はそのまま。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

test("migration 6: abort かつ archived 未設定の成果物だけ archived=true にする", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-mig6-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  P.migrate(db, 5);
  const project = P.createProject(db, { slug: "legacy-abort" });
  const insert = (id, meta) => {
    P.run(db,
      "INSERT INTO deliverable (project_id, id, card_id, title, ref, kind, meta_json, created_at, updated_at) VALUES (?, ?, NULL, ?, '', 'note', ?, ?, ?)",
      project.projectId, id, "d" + id, JSON.stringify(meta), "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  };
  insert(1, { verdict: "abort" });
  insert(2, { verdict: "abort", archived: false });
  insert(3, { verdict: "pass" });
  insert(4, { verdict: "abort", archived: true, userComment: "keep" });

  assert.deepEqual(P.migrate(db).applied, [6, 7, 8, 9], "only v6-v9 run");
  assert.equal(P.schemaVersion(db), 9);
  assert.equal(P.getDeliverable(db, project.projectId, 1).meta.archived, true, "未設定の abort 行に立つ");
  assert.equal(P.getDeliverable(db, project.projectId, 2).meta.archived, false, "明示 false は触らない");
  assert.equal(P.getDeliverable(db, project.projectId, 3).meta.archived, undefined, "abort 以外は触らない");
  assert.deepEqual(P.getDeliverable(db, project.projectId, 4).meta, { verdict: "abort", archived: true, userComment: "keep" });
  assert.deepEqual(P.migrate(db).applied, []);
});
