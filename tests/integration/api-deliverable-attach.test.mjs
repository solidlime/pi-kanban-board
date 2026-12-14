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
