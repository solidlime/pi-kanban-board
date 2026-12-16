// 判定の二重管理の一本化: カードの verdict ラベル ↔ 紐付く成果物の meta.verdict の同期。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-verdict-sync-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  P.migrate(db);
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return db;
}

test("updateCard: verdict ラベルを 1 個に正規化し、紐付く成果物の meta.verdict を揃える", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "vs-card" });
  const card = P.createCard(db, { projectId: "vs-card", columnId: "todo", title: "card", labels: ["retake"] });
  const d = P.createDeliverable(db, { projectId: "vs-card", title: "d", cardId: card.id });
  P.updateCard(db, "vs-card", card.id, { labels: ["retake"] }, { actor: "ui" });
  const before = P.getDeliverable(db, "vs-card", d.id);
  assert.equal(before.meta.verdict, "retake");

  const updated = P.updateCard(db, "vs-card", card.id, { labels: ["review:qa", "pass", "retake"] }, { actor: "ui" });
  assert.deepEqual(updated.labels, ["review:qa", "pass"], "verdict ラベルは 1 個（優先順位 pass > retake）");
  const after = P.getDeliverable(db, "vs-card", d.id);
  assert.equal(after.meta.verdict, "pass", "紐付く成果物の meta.verdict も揃う");

  const tl = P.listTimeline(db, "vs-card");
  const ev = tl.find(e => e.entityType === "deliverable" && e.entityId === "vs-card#" + d.id && e.kind === "deliverable.updated");
  assert.ok(ev);
  assert.deepEqual(ev.payload, { id: d.id, patches: ["meta"], changes: { verdict: [null, "retake"] } });
});

test("updateDeliverable: 紐付く成果物の meta 変更がカードのラベルと他の成果物へ伝播する", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "vs-deliv" });
  const card = P.createCard(db, { projectId: "vs-deliv", columnId: "todo", title: "card" });
  const d1 = P.createDeliverable(db, { projectId: "vs-deliv", title: "d1", cardId: card.id });
  const d2 = P.createDeliverable(db, { projectId: "vs-deliv", title: "d2", cardId: card.id });
  const orphan = P.createDeliverable(db, { projectId: "vs-deliv", title: "orphan", meta: { verdict: "spin" } });
  P.updateCard(db, "vs-deliv", card.id, { labels: ["review:qa", "retake"] }, { actor: "ui" });

  P.updateDeliverable(db, "vs-deliv", d1.id, { meta: { verdict: "final", comment: "keep" } }, "agent");
  const cardAfter = P.getCard(db, "vs-deliv", card.id);
  assert.deepEqual(cardAfter.labels, ["review:qa", "final"], "カードのラベルが meta.verdict に追従する");
  assert.equal(P.getDeliverable(db, "vs-deliv", d1.id).meta.verdict, "final");
  assert.equal(P.getDeliverable(db, "vs-deliv", d1.id).meta.comment, "keep", "他のキーは保持");
  assert.equal(P.getDeliverable(db, "vs-deliv", d2.id).meta.verdict, "final", "他の紐付き成果物も揃う");
  assert.equal(P.getDeliverable(db, "vs-deliv", orphan.id).meta.verdict, "spin", "孤立成果物は触らない");

  const eventsBefore = P.listTimeline(db, "vs-deliv").filter(e => e.entityType === "card" && e.kind === "card.updated").length;
  P.updateDeliverable(db, "vs-deliv", d2.id, { meta: { verdict: "final", comment: "same" } }, "agent");
  assert.equal(P.getCard(db, "vs-deliv", card.id).version, cardAfter.version, "同じ判定ではカードを触らない");
  assert.equal(P.listTimeline(db, "vs-deliv").filter(e => e.entityType === "card" && e.kind === "card.updated").length, eventsBefore);

  const orphanUpdated = P.updateDeliverable(db, "vs-deliv", orphan.id, { meta: { verdict: "final" } });
  assert.equal(orphanUpdated.cardId, null);
  assert.equal(orphanUpdated.meta.verdict, "final", "孤立は従来どおり meta.verdict が真実");
});

test("createDeliverable: meta.verdict 付き追加はカードの判定をその値に揃える（#87 + 同期）", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "vs-create" });
  const card = P.createCard(db, { projectId: "vs-create", columnId: "todo", title: "card" });
  const existing = P.createDeliverable(db, { projectId: "vs-create", title: "old", cardId: card.id });
  P.updateCard(db, "vs-create", card.id, { labels: ["review:qa", "pass"] }, { actor: "ui" });

  const beforeEvents = P.listTimeline(db, "vs-create").filter(e => e.entityType === "card" && e.kind === "card.updated").length;
  const added = P.createDeliverable(db, { projectId: "vs-create", title: "new", cardId: card.id, meta: { verdict: "final" } });
  const cardAfter = P.getCard(db, "vs-create", card.id);
  assert.deepEqual(cardAfter.labels, ["review:qa", "final"], "クリア後に新しい判定が採用される");
  assert.equal(P.getDeliverable(db, "vs-create", added.id).meta.verdict, "final");
  assert.equal(P.getDeliverable(db, "vs-create", existing.id).meta.verdict, "final", "既存の紐付き成果物も揃う");

  const cardEvents = P.listTimeline(db, "vs-create").filter(e => e.entityType === "card" && e.kind === "card.updated");
  assert.equal(cardEvents.length - beforeEvents, 2, "クリア + 設定の 2 イベント");
});

test("7950x 再現: ラベル review のみ + 成果物 meta final でラベルに final が乗る", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "vs-7950x" });
  const card = P.createCard(db, { projectId: "vs-7950x", columnId: "todo", title: "card", labels: ["review:qa"] });
  const d = P.createDeliverable(db, { projectId: "vs-7950x", title: "out", cardId: card.id, meta: { verdict: "final" } });
  assert.deepEqual(P.getCard(db, "vs-7950x", card.id).labels, ["review:qa", "final"]);
  assert.equal(P.getDeliverable(db, "vs-7950x", d.id).meta.verdict, "final");
});

test("clearCardVerdictInTx: 成果物の meta.verdict も消し、archived は触らず中止解除の規則も適用しない", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "vs-clear" });
  const card = P.createCard(db, { projectId: "vs-clear", columnId: "todo", title: "card" });
  const d = P.createDeliverable(db, { projectId: "vs-clear", title: "old", cardId: card.id });
  P.updateCard(db, "vs-clear", card.id, { labels: ["abort"] }, { actor: "ui" });
  const aborted = P.getDeliverable(db, "vs-clear", d.id);
  assert.equal(aborted.meta.verdict, "abort");
  assert.equal(aborted.meta.archived, true, "abort ラベルで自動アーカイブ");

  const added = P.createDeliverable(db, { projectId: "vs-clear", title: "new", cardId: card.id });
  assert.deepEqual(P.getCard(db, "vs-clear", card.id).labels, []);
  const after = P.getDeliverable(db, "vs-clear", d.id);
  assert.equal(after.meta.verdict, undefined, "紐付く成果物の meta.verdict を消す");
  assert.equal(after.meta.archived, true, "中止解除の archived=false は適用しない");
  assert.equal(P.getDeliverable(db, "vs-clear", added.id).meta.verdict, undefined);
});

test("updateDeliverable: 付け替えは移動先カードの判定をリセットする", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "vs-move" });
  const src = P.createCard(db, { projectId: "vs-move", columnId: "todo", title: "src" });
  const dst = P.createCard(db, { projectId: "vs-move", columnId: "todo", title: "dst", labels: ["retake"] });
  const d = P.createDeliverable(db, { projectId: "vs-move", title: "d", cardId: src.id });
  P.updateCard(db, "vs-move", src.id, { labels: ["final"] }, { actor: "ui" });
  assert.equal(P.getDeliverable(db, "vs-move", d.id).meta.verdict, "final");

  P.updateDeliverable(db, "vs-move", d.id, { cardId: dst.id }, "agent");
  assert.deepEqual(P.getCard(db, "vs-move", dst.id).labels, [], "移動先カードの判定をクリア");
  assert.equal(P.getDeliverable(db, "vs-move", d.id).meta.verdict, undefined, "移動した成果物の判定もクリア");
  assert.deepEqual(P.getCard(db, "vs-move", src.id).labels, ["final"], "移動元カードは触らない");
});
