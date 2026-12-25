// #99: GUI からの成果物判定・コメント変更が deliverable.updated の payload.changes に載る。
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_ts-hooks.mjs";
import { startTestServer } from "../helpers/server.mjs";

async function seedDeliverable(call, project, cardId, title) {
  const res = await call("POST", "/api/deliverables", { project, title, ref: "/tmp/clip.mp4", cardId });
  assert.equal(res.status, 201, res.text);
  return res.data.deliverable.id;
}

async function lastDelivEvent(call, project, id) {
  const tl = await call("GET", `/api/timeline?project=${project}&limit=1000`);
  assert.equal(tl.status, 200, tl.text);
  return tl.data.events
    .filter((e) => e.kind === "deliverable.updated" && e.payload.id === id)
    .at(-1);
}

test("PATCH /api/deliverables の meta verdict/comment 変更が payload.changes に載る（archived だけは載せない）", async (t) => {
  const { call } = await startTestServer(t, "kb-reaction-changes-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "att", title: "card" });
  const id = await seedDeliverable(call, "att", card.data.card.id, "clip");

  const set = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "retake" } });
  assert.equal(set.status, 200, set.text);
  const e1 = await lastDelivEvent(call, "att", id);
  assert.deepEqual(e1.payload.patches, ["meta"], "既存の patches はそのまま");
  assert.deepEqual(e1.payload.changes, { verdict: [null, "retake"] });

  const both = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "pass", userComment: "いい" } });
  assert.equal(both.status, 200, both.text);
  const e2 = await lastDelivEvent(call, "att", id);
  assert.deepEqual(e2.payload.changes, { verdict: ["retake", "pass"], comment: "いい" });

  const longer = "あ".repeat(250);
  await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "pass", userComment: longer } });
  const e3 = await lastDelivEvent(call, "att", id);
  assert.equal(Array.from(e3.payload.changes.comment).length, 200, "comment は 200 字まで");
  assert.equal(e3.payload.changes.verdict, undefined, "不変の verdict は載せない");

  const archivedOnly = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "pass", userComment: longer, archived: true } });
  assert.equal(archivedOnly.status, 200, archivedOnly.text);
  const e4 = await lastDelivEvent(call, "att", id);
  assert.equal(e4.payload.changes, undefined, "archived だけの変化に changes は載せない");

  const agentMemo = await call("PATCH", `/api/deliverables/att/${id}`, { meta: { verdict: "pass", userComment: longer, archived: true, comment: "agent memo" } });
  assert.equal(agentMemo.status, 200, agentMemo.text);
  const e5 = await lastDelivEvent(call, "att", id);
  assert.equal(e5.payload.changes, undefined, "エージェント側 meta.comment の変化は changes に載せない");
});

test("GUI カード判定ラベル変更（PATCH cards labels）由来の deliverable.updated にも changes が載る", async (t) => {
  const { call } = await startTestServer(t, "kb-reaction-sync-");
  assert.equal((await call("POST", "/api/projects", { slug: "att" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "att", title: "card" });
  const cardId = card.data.card.id;
  const id = await seedDeliverable(call, "att", cardId, "clip");

  const retake = await call("PATCH", `/api/cards/att/${cardId}`, { labels: ["retake"], version: card.data.card.version });
  assert.equal(retake.status, 200, retake.text);
  const tl1 = await call("GET", "/api/timeline?project=att&limit=1000");
  const e1 = tl1.data.events.filter((e) => e.kind === "deliverable.updated" && e.payload.id === id).at(-1);
  assert.equal(e1.actor, "ui", "actor は ui のまま");
  assert.deepEqual(e1.payload.changes, { verdict: [null, "retake"] });

  const pass = await call("PATCH", `/api/cards/att/${cardId}`, { labels: ["pass"], version: retake.data.card.version });
  assert.equal(pass.status, 200, pass.text);
  const tl2 = await call("GET", "/api/timeline?project=att&limit=1000");
  const e2 = tl2.data.events.filter((e) => e.kind === "deliverable.updated" && e.payload.id === id).at(-1);
  assert.deepEqual(e2.payload, { id, patches: ["meta"], changes: { verdict: ["retake", "pass"] } });
});
