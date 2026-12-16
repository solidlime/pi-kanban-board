// #97: 成果物のアーカイブ完了判定。全成果物がアーカイブされたらカードを done へ自動移動し、
// アーカイブ解除で done から todo へ戻す。中止(abort)由来の自動アーカイブでは列を動かさない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-archive-done-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  P.migrate(db);
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return db;
}

test("手動アーカイブ: 成果物1件をアーカイブすると todo カードが done へ移動する", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-one" });
  const card = P.createCard(db, { projectId: "ac-one", columnId: "todo", title: "card" });
  const d = P.createDeliverable(db, { projectId: "ac-one", title: "d", cardId: card.id });

  P.updateDeliverable(db, "ac-one", d.id, { meta: { archived: true } }, "ui");

  const after = P.getCard(db, "ac-one", card.id);
  assert.equal(after.columnId, "done");
  assert.equal(after.version, card.version + 1);
  assert.ok(after.movedAt);
  assert.ok(after.closedAt);
  const tl = P.listTimeline(db, "ac-one");
  const ev = tl.find(e => e.entityType === "card" && e.kind === "card.moved");
  assert.ok(ev, "card.moved タイムライン");
  assert.equal(ev.actor, "ui");
  assert.deepEqual(ev.payload, { id: card.id, from: "todo", to: "done", version: after.version });
});

test("手動アーカイブ: doing カードも done へ移動する", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-doing" });
  const card = P.createCard(db, { projectId: "ac-doing", columnId: "doing", title: "card" });
  const d = P.createDeliverable(db, { projectId: "ac-doing", title: "d", cardId: card.id });
  P.updateDeliverable(db, "ac-doing", d.id, { meta: { archived: true } });
  assert.equal(P.getCard(db, "ac-doing", card.id).columnId, "done");
});

test("2件中1件だけアーカイブでは動かない、2件目で done", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-two" });
  const card = P.createCard(db, { projectId: "ac-two", columnId: "todo", title: "card" });
  const d1 = P.createDeliverable(db, { projectId: "ac-two", title: "d1", cardId: card.id });
  const d2 = P.createDeliverable(db, { projectId: "ac-two", title: "d2", cardId: card.id });

  P.updateDeliverable(db, "ac-two", d1.id, { meta: { archived: true } });
  assert.equal(P.getCard(db, "ac-two", card.id).columnId, "todo", "1件残っている間は動かさない");
  assert.equal(P.listTimeline(db, "ac-two").filter(e => e.kind === "card.moved").length, 0);

  P.updateDeliverable(db, "ac-two", d2.id, { meta: { archived: true } });
  assert.equal(P.getCard(db, "ac-two", card.id).columnId, "done");
});

test("verdict abort 由来の自動アーカイブでは列を動かさない", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-abort" });
  const card1 = P.createCard(db, { projectId: "ac-abort", columnId: "todo", title: "c1" });
  const d1 = P.createDeliverable(db, { projectId: "ac-abort", title: "d1", cardId: card1.id });
  P.updateDeliverable(db, "ac-abort", d1.id, { meta: { verdict: "abort" } });
  assert.equal(P.getDeliverable(db, "ac-abort", d1.id).meta.archived, true);
  assert.equal(P.getCard(db, "ac-abort", card1.id).columnId, "todo", "成果物の abort では動かさない");

  const card2 = P.createCard(db, { projectId: "ac-abort", columnId: "doing", title: "c2" });
  const d2 = P.createDeliverable(db, { projectId: "ac-abort", title: "d2", cardId: card2.id });
  P.updateCard(db, "ac-abort", card2.id, { labels: ["abort"] }, { actor: "ui" });
  assert.equal(P.getDeliverable(db, "ac-abort", d2.id).meta.archived, true);
  assert.equal(P.getCard(db, "ac-abort", card2.id).columnId, "doing", "カードラベルの abort でも動かさない");
});

test("アーカイブ解除: done カードは todo へ戻る", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-unarch" });
  const card = P.createCard(db, { projectId: "ac-unarch", columnId: "todo", title: "card" });
  const d = P.createDeliverable(db, { projectId: "ac-unarch", title: "d", cardId: card.id });
  P.updateDeliverable(db, "ac-unarch", d.id, { meta: { archived: true } });
  assert.equal(P.getCard(db, "ac-unarch", card.id).columnId, "done");

  P.updateDeliverable(db, "ac-unarch", d.id, { meta: { archived: false } });
  const after = P.getCard(db, "ac-unarch", card.id);
  assert.equal(after.columnId, "todo");
  assert.equal(after.closedAt, null);
});

test("アーカイブ解除: todo/doing に居るカードは触らない", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-unarch-stay" });
  const cardTodo = P.createCard(db, { projectId: "ac-unarch-stay", columnId: "todo", title: "todo" });
  const dTodo = P.createDeliverable(db, { projectId: "ac-unarch-stay", title: "d1", cardId: cardTodo.id });
  P.updateDeliverable(db, "ac-unarch-stay", dTodo.id, { meta: { verdict: "abort" } });
  P.updateDeliverable(db, "ac-unarch-stay", dTodo.id, { meta: { archived: false } });
  assert.equal(P.getCard(db, "ac-unarch-stay", cardTodo.id).columnId, "todo");

  const cardDoing = P.createCard(db, { projectId: "ac-unarch-stay", columnId: "doing", title: "doing" });
  const dDoing = P.createDeliverable(db, { projectId: "ac-unarch-stay", title: "d2", cardId: cardDoing.id });
  P.updateDeliverable(db, "ac-unarch-stay", dDoing.id, { meta: { verdict: "abort" } });
  P.updateDeliverable(db, "ac-unarch-stay", dDoing.id, { meta: { archived: false } });
  assert.equal(P.getCard(db, "ac-unarch-stay", cardDoing.id).columnId, "doing");
});

test("カードラベル abort→pass の自動解除で done カードが todo へ戻る", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-label" });
  const card = P.createCard(db, { projectId: "ac-label", columnId: "todo", title: "card", labels: ["pass"] });
  const d = P.createDeliverable(db, { projectId: "ac-label", title: "d", cardId: card.id, meta: { verdict: "pass" } });
  P.updateDeliverable(db, "ac-label", d.id, { meta: { archived: true } });
  assert.equal(P.getCard(db, "ac-label", card.id).columnId, "done");

  P.updateCard(db, "ac-label", card.id, { labels: ["abort"] }, { actor: "ui" });
  assert.equal(P.getCard(db, "ac-label", card.id).columnId, "done", "abort では動かさない");

  P.updateCard(db, "ac-label", card.id, { labels: ["pass"] }, { actor: "ui" });
  assert.equal(P.getDeliverable(db, "ac-label", d.id).meta.archived, false);
  assert.equal(P.getCard(db, "ac-label", card.id).columnId, "todo", "自動解除で todo へ戻る");
});

test("成果物ゼロのカードはラベルを経由しても動かない", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "ac-zero" });
  const card = P.createCard(db, { projectId: "ac-zero", columnId: "todo", title: "card", labels: ["abort"] });
  P.updateCard(db, "ac-zero", card.id, { labels: ["pass"] }, { actor: "ui" });
  assert.equal(P.getCard(db, "ac-zero", card.id).columnId, "todo");
});
