// #47: 孤立成果物（cardId 無しで deliverable された行）をカードへ紐付ける PATCH。
// 判定欄が出ない問題の根本対処で、HTTP だけを見る（temp home）。
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_ts-hooks.mjs";
import { startTestServer } from "../helpers/server.mjs";
import path from "node:path";

// 既存の孤立成果物（card_id NULL）を fixture にするときだけ repos 直書きでシードする。
async function seedOrphan(home, projectId, title, extra = {}) {
  const { openDb, closeDb } = await import("../../src/persistence/db.ts");
  const { DB_FILE } = await import("../../src/shared/constants.ts");
  const { createDeliverable } = await import("../../src/persistence/repos.ts");
  const db = openDb(path.join(home, DB_FILE));
  try { return createDeliverable(db, { projectId, title, ...extra }, "test"); }
  finally { closeDb(db); }
}

test("deliverable: 孤立を PATCH cardId で紐付けできる / 解除は 400 / 存在しないカードは 404", async (t) => {
  const { call, home } = await startTestServer(t, "kb-attach-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "att", title: "受け皿" });
  assert.equal(card.status, 201);
  const cardId = card.data.card.id;

  const made = await seedOrphan(home, "att", "clip.mp4", { ref: "/tmp/clip.mp4" });
  const id = made.id;
  assert.equal(made.cardId, null, "既存の孤立成果物が出発点");

  const patched = await call("PATCH", `/api/deliverables/att/${id}`, { cardId });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.deliverable.cardId, cardId);
  assert.equal(patched.data.deliverable.id, id, "同じ行を書き換える（作り直さない）");
  assert.equal(patched.data.deliverable.title, "clip.mp4", "触っていない列はそのまま");

  const listed = await call("GET", `/api/deliverables?project=att&cardId=${cardId}`);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.data.deliverables.map(d => d.id), [id], "紐付けた成果物がカードで引ける");

  const unknown = await call("PATCH", `/api/deliverables/att/${id}`, { cardId: 9999 });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error.code, "NOT_FOUND");

  for (const v of [null, 0]) {
    const detached = await call("PATCH", `/api/deliverables/att/${id}`, { cardId: v });
    assert.equal(detached.status, 400, `cardId=${v} で解除できてしまう`);
    assert.equal(detached.json.error.code, "BAD_REQUEST");
  }
  const still = await call("GET", `/api/deliverables?project=att&cardId=${cardId}`);
  assert.deepEqual(still.data.deliverables.map(d => d.id), [id], "拒否後も紐付けが残る");
});

// #49: 紐付けの無い成果物は、自分の meta.verdict に判定を持つ（カードのラベルとは別）。
test("deliverable: PATCH meta で判定を保存し、読み戻せる / 非オブジェクトの meta は 400", async (t) => {
  const { call, home } = await startTestServer(t, "kb-verdict-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const id = (await seedOrphan(home, "att", "clip.mp4", { ref: "/tmp/clip.mp4" })).id;

  const set = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "pass", note: "keep" } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.data.deliverable.meta, { verdict: "pass", note: "keep" }, "meta はそのまま保存される");

  const listed = await call("GET", "/api/deliverables?project=att");
  assert.equal(listed.data.deliverables[0].meta.verdict, "pass", "一覧の読み戻しも判定を持つ");

  const cleared = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: null } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.deliverable.meta.verdict, null, "null は解除として読み戻せる");

  const unknown = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "maybenot" } });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.data.deliverable.meta.verdict, undefined, "未知の判定値は捨てる（400 にはしない）");

  for (const meta of ["pass", ["pass"], 42, null]) {
    const bad = await call("PATCH", `/api/deliverables/att/${id}`, { meta });
    assert.equal(bad.status, 400, "配列・文字列・数値・null の meta は弾く");
    assert.equal(bad.json.error.code, "VALIDATION");
  }
});

// 判定ワードの入れ替え（合格/リテイク/保留 → 通過/要修正/確定）: 保存値は 3 語だけを受け、
// 旧 'hold'（保留）は読み込みで未判定に戻る。行は書き換えない。
test("deliverable: 判定は pass / retake / final だけを受け、旧 hold（保留）は未判定に戻る", async (t) => {
  const { call, home } = await startTestServer(t, "kb-verdict-words-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const id = (await seedOrphan(home, "att", "clip.mp4", { ref: "/tmp/clip.mp4" })).id;

  for (const v of ["pass", "retake", "final"]) {
    const set = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: v } });
    assert.equal(set.status, 200);
    assert.equal(set.data.deliverable.meta.verdict, v, `${v} は新 3 語なので保存される`);
  }

  const legacy = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "hold" } });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.data.deliverable.meta.verdict, undefined, "旧 保留(hold) は受け付けない");
  const listed = await call("GET", "/api/deliverables?project=att");
  assert.equal(listed.data.deliverables[0].meta.verdict, undefined, "読み戻しでも未判定のまま");
});

test("card: 旧判定ラベル hold は読み込みで落ち、判定でないラベルは残る", async (t) => {
  const { call } = await startTestServer(t, "kb-verdict-labels-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "att", title: "旧判定つき", labels: ["review:qa", "hold", "retake"] });
  assert.equal(card.status, 201);
  assert.deepEqual(card.data.card.labels, ["review:qa", "retake"], "hold は未判定に戻す（行は書き換えない）");

  const board = await call("GET", "/api/board?project=att");
  const read = board.data.cards.find(c => c.id === card.data.card.id);
  assert.deepEqual(read.labels, ["review:qa", "retake"], "読み戻しでも同じ");
});


// #85: 明示アーカイブ。POST でも meta.archived を受け付け、PATCH で付け外しできる。
test("deliverable: POST/PATCH meta の archived を保存して戻せる", async (t) => {
  const { call } = await startTestServer(t, "kb-arch-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "att", title: "arch" });
  const made = await call("POST", "/api/deliverables", {
    project: "att", title: "clip.mp4", ref: "/tmp/clip.mp4", cardId: card.data.card.id, meta: { archived: true },
  });
  assert.equal(made.status, 201);
  assert.equal(made.data.deliverable.meta.archived, true, "POST の meta.archived が落ちる");
  const id = made.data.deliverable.id;
  const off = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { archived: false } });
  assert.equal(off.status, 200);
  assert.equal(off.data.deliverable.meta.archived, false);
});


// #87: adding a deliverable through HTTP clears the linked card's verdict and leaves a card.updated event.
test("deliverable: POST clears the linked card verdict", async (t) => {
  const { call } = await startTestServer(t, "kb-deliv-verdict-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "att", title: "判定つき", labels: ["review:qa", "pass"] });
  assert.equal(card.status, 201);
  const cardId = card.data.card.id;
  const made = await call("POST", "/api/deliverables", { project: "att", title: "clip.mp4", cardId });
  assert.equal(made.status, 201);
  const board = await call("GET", "/api/board?project=att");
  assert.deepEqual(board.data.cards.find((c) => c.id === cardId).labels, ["review:qa"], "HTTP add resets verdict labels only");
  const timeline = await call("GET", "/api/timeline?project=att");
  const ev = timeline.data.events.find((e) => e.entityType === "card" && e.kind === "card.updated" && e.entityId.endsWith("#" + cardId));
  assert.ok(ev, "card.updated event recorded");
  assert.deepEqual(ev.payload.patches, ["labels"]);
});

test("deliverable: POST は cardId 必須（未指定・0以下・不存在は 400）", async (t) => {
  const { call } = await startTestServer(t, "kb-reqcard-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  for (const body of [
    { project: "att", title: "no card" },
    { project: "att", title: "zero", cardId: 0 },
    { project: "att", title: "negative", cardId: -1 },
    { project: "att", title: "ghost", cardId: 9999 },
  ]) {
    const res = await call("POST", "/api/deliverables", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.json.error.code, "BAD_REQUEST");
  }
  const listed = await call("GET", "/api/deliverables?project=att");
  assert.deepEqual(listed.data.deliverables, [], "拒否した POST は行残しにしない");
});

test("deliverable: 既存の孤立成果物は PATCH で判定/コメント/アーカイブできる", async (t) => {
  const { call, home } = await startTestServer(t, "kb-orphan-meta-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const id = (await seedOrphan(home, "att", "old.mp4", { ref: "/tmp/old.mp4" })).id;
  const set = await call("PATCH", `/api/deliverables/att/${id}`, {
    meta: { verdict: "final", comment: "kept", archived: true },
  });
  assert.equal(set.status, 200);
  assert.deepEqual(set.data.deliverable.meta, { verdict: "final", comment: "kept", archived: true });
  assert.equal(set.data.deliverable.cardId, null, "孤立のまま判定等だけ更新");
});
