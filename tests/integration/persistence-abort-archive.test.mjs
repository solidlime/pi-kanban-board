// 中止(abort) の自動アーカイブ: 成果物自身の meta.verdict と、カードの verdict ラベルの両経路。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-abort-arch-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  P.migrate(db);
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return db;
}

test("createDeliverable: meta.verdict=abort は作成時点で archived=true", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "arch-create" });
  const d = P.createDeliverable(db, { projectId: "arch-create", title: "gave up", meta: { verdict: "abort" } });
  assert.equal(d.meta.archived, true);
  assert.equal(d.meta.verdict, "abort");
});

test("updateDeliverable: 判定遷移で archived を立て、中止解除で戻し、同一判定では触らない", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "arch-edit" });
  const d = P.createDeliverable(db, { projectId: "arch-edit", title: "work", meta: { verdict: "pass" } });
  assert.equal(d.meta.archived, undefined);

  const aborted = P.updateDeliverable(db, "arch-edit", d.id, { meta: { verdict: "abort" } });
  assert.equal(aborted.meta.archived, true);

  // 中止中に手で戻した archived=false は、同じ判定の書き込みで再強制されない
  const manual = P.updateDeliverable(db, "arch-edit", d.id, { meta: { verdict: "abort", archived: false } });
  assert.equal(manual.meta.archived, false);
  const stillManual = P.updateDeliverable(db, "arch-edit", d.id, { meta: { verdict: "abort", archived: false, comment: "kept" } });
  assert.equal(stillManual.meta.archived, false);

  // 中止から別判定へで、archived===true なら false に戻る
  const reAborted = P.updateDeliverable(db, "arch-edit", d.id, { meta: { verdict: "abort", archived: true } });
  assert.equal(reAborted.meta.archived, true);
  const passed = P.updateDeliverable(db, "arch-edit", d.id, { meta: { verdict: "pass", archived: true } });
  assert.equal(passed.meta.archived, false);

  // 未判定へ戻しても同様
  const nulled = P.updateDeliverable(db, "arch-edit", d.id, { meta: { verdict: "abort" } });
  assert.equal(nulled.meta.archived, true);
  const cleared = P.updateDeliverable(db, "arch-edit", d.id, { meta: { archived: true } });
  assert.equal(cleared.meta.archived, false);
});

test("updateCard: ラベルが abort になると紐付く成果物をアーカイブし、タイムラインを出す", (t) => {
  const db = tempDb(t);
  P.createProject(db, { slug: "arch-card" });
  const card = P.createCard(db, { projectId: "arch-card", columnId: "todo", title: "reviewed" });
  const otherCard = P.createCard(db, { projectId: "arch-card", columnId: "todo", title: "other" });
  const linked = P.createDeliverable(db, { projectId: "arch-card", title: "a", cardId: card.id, meta: { verdict: "pass" } });
  const unlinked = P.createDeliverable(db, { projectId: "arch-card", title: "b" });
  const otherLinked = P.createDeliverable(db, { projectId: "arch-card", title: "c", cardId: otherCard.id });

  P.updateCard(db, "arch-card", card.id, { labels: ["review:qa", "abort"] }, { actor: "ui" });

  const afterLinked = P.getDeliverable(db, "arch-card", linked.id);
  assert.equal(afterLinked.meta.archived, true, "紐付く成果物は自動アーカイブ");
  assert.equal(P.getDeliverable(db, "arch-card", unlinked.id).meta.archived, undefined, "未紐付けは触らない");
  assert.equal(P.getDeliverable(db, "arch-card", otherLinked.id).meta.archived, undefined, "別カードは触らない");

  const tl = P.listTimeline(db, "arch-card");
  const ev = tl.filter(e => e.entityType === "deliverable" && e.entityId === "arch-card#" + linked.id && e.kind === "deliverable.updated").at(-1);
  assert.ok(ev, "deliverable.updated が同じ tx で出る");
  assert.deepEqual(ev.payload, { id: linked.id, patches: ["meta"], changes: { verdict: ["pass", "abort"] } });
  assert.equal(ev.actor, "ui");
  assert.equal(ev.at, afterLinked.updatedAt, "card 書き込みと同じ時刻");

  // ラベルを pass に戻すと、archived===true だった成果物だけ false に戻る
  P.updateCard(db, "arch-card", card.id, { labels: ["pass"] }, { actor: "ui" });
  assert.equal(P.getDeliverable(db, "arch-card", linked.id).meta.archived, false);
  assert.equal(P.getDeliverable(db, "arch-card", unlinked.id).meta.archived, undefined);

  // 判定が変わらない labels 書き込みでは archived に触らない
  P.updateCard(db, "arch-card", card.id, { labels: ["abort"] }, { actor: "ui" });
  assert.equal(P.getDeliverable(db, "arch-card", linked.id).meta.archived, true);
  P.updateDeliverable(db, "arch-card", linked.id, { meta: { verdict: "abort" } });
  P.updateDeliverable(db, "arch-card", linked.id, { meta: { verdict: "abort", archived: false } });
  assert.equal(P.getDeliverable(db, "arch-card", linked.id).meta.archived, false, "同一 abort 判定の meta 書き込みで再強制しない");
  P.updateCard(db, "arch-card", card.id, { labels: ["abort"], title: "renamed" }, { actor: "ui" });
  assert.equal(P.getDeliverable(db, "arch-card", linked.id).meta.archived, false, "同一 abort ラベルの更新で再強制しない");
});
