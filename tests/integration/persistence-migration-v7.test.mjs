// v7: カードの verdict ラベルを真実として、紐付く成果物の meta.verdict を揃える修復。
// カードラベルが無ければ最新成果物の meta.verdict を採用する。孤立成果物は触らない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

test("migration 7: カード判定と紐付く成果物の meta.verdict を揃える", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-mig7-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  P.migrate(db, 6);
  const project = P.createProject(db, { slug: "legacy-verdict" });
  const pid = project.projectId;
  const mkCard = (title, labels) => P.createCard(db, { projectId: pid, columnId: "todo", title, labels });
  const cardA = mkCard("A", ["review:qa"]);
  const cardB = mkCard("B", ["retake"]);
  const cardC = mkCard("C", []);
  const cardD = mkCard("D", []);
  const cardF = mkCard("F", ["pass"]);
  const ts = "2026-01-01T00:00:00.000Z";
  const addDeliv = (id, cardId, meta) => P.run(db,
    "INSERT INTO deliverable (project_id, id, card_id, title, ref, kind, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'note', ?, ?, ?)",
    pid, id, cardId, "d" + id, JSON.stringify(meta), ts, ts);

  addDeliv(1, cardA.id, { verdict: "pass" });
  addDeliv(2, cardA.id, { verdict: "final", archived: true, comment: "keep" });
  addDeliv(3, cardB.id, { verdict: "pass" });
  addDeliv(4, cardB.id, { verdict: "final" });
  addDeliv(5, cardC.id, { verdict: "abort", archived: true });
  addDeliv(6, cardC.id, {});
  addDeliv(7, null, { verdict: "spin" });
  addDeliv(8, cardF.id, { verdict: "retake" });

  const beforeA = P.getCard(db, pid, cardA.id);
  const eventsBefore = db.prepare("SELECT COUNT(*) AS n FROM timeline_event").get().n;

  assert.deepEqual(P.migrate(db).applied, [7, 8], "v7 and v8 run");
  assert.equal(P.schemaVersion(db), 8);
  assert.notEqual(P.schemaVersion(db), 6);

  // A: ラベルは review のみ、最新成果物(2)の final を採用し、全成果物を final に揃える
  const afterA = P.getCard(db, pid, cardA.id);
  assert.deepEqual(afterA.labels, ["review:qa", "final"]);
  assert.equal(afterA.version, beforeA.version, "version は変えない");
  assert.equal(afterA.updatedAt, beforeA.updatedAt, "updated_at は変えない");
  assert.deepEqual(P.getDeliverable(db, pid, 1).meta, { verdict: "final" });
  assert.deepEqual(P.getDeliverable(db, pid, 2).meta, { verdict: "final", archived: true, comment: "keep" });

  // B: ラベル retake が勝ち、成果物 pass/final は retake に揃う
  assert.deepEqual(P.getCard(db, pid, cardB.id).labels, ["retake"]);
  assert.equal(P.getDeliverable(db, pid, 3).meta.verdict, "retake");
  assert.equal(P.getDeliverable(db, pid, 4).meta.verdict, "retake");

  // C: ラベル無し・最新(6)も未判定 → 全成果物の verdict を消す。archived は不変
  assert.deepEqual(P.getCard(db, pid, cardC.id).labels, []);
  assert.deepEqual(P.getDeliverable(db, pid, 5).meta, { archived: true });
  assert.deepEqual(P.getDeliverable(db, pid, 6).meta, {});

  // D: 成果物が無いカードは触らない
  assert.deepEqual(P.getCard(db, pid, cardD.id).labels, []);

  // F: ラベル pass が成果物 retake を上書きする
  assert.deepEqual(P.getDeliverable(db, pid, 8).meta, { verdict: "pass" });

  // 孤立成果物は触らない
  assert.deepEqual(P.getDeliverable(db, pid, 7).meta, { verdict: "spin" });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timeline_event").get().n, eventsBefore, "timeline イベントは出さない");
  assert.deepEqual(P.migrate(db).applied, []);
});
