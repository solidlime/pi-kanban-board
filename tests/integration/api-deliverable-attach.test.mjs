// #47: 孤立成果物（cardId 無しで deliverable された行）をカードへ紐付ける PATCH。
// 判定欄が出ない問題の根本対処で、HTTP だけを見る（temp home）。
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_ts-hooks.mjs";
import { startTestServer } from "../helpers/server.mjs";

test("deliverable: PATCH cardId で紐付け、cardId= で引ける / 存在しないカードは 404", async (t) => {
  const { call } = await startTestServer(t, "kb-attach-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "att", title: "受け皿" });
  assert.equal(card.status, 201);
  const cardId = card.data.card.id;

  const made = await call("POST", "/api/deliverables", { project: "att", title: "clip.mp4", ref: "/tmp/clip.mp4" });
  assert.equal(made.status, 201);
  const id = made.data.deliverable.id;
  assert.equal(made.data.deliverable.cardId, null, "cardId 無しの deliverable が出発点");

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

  const detached = await call("PATCH", `/api/deliverables/att/${id}`, { cardId: null });
  assert.equal(detached.status, 200);
  assert.equal(detached.data.deliverable.cardId, null, "null は紐付けを外す");
});

// #49: 紐付けの無い成果物は、自分の meta.verdict に判定を持つ（カードのラベルとは別）。
test("deliverable: PATCH meta で判定を保存し、読み戻せる / 非オブジェクトの meta は 400", async (t) => {
  const { call } = await startTestServer(t, "kb-verdict-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const made = await call("POST", "/api/deliverables", { project: "att", title: "clip.mp4", ref: "/tmp/clip.mp4" });
  const id = made.data.deliverable.id;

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
