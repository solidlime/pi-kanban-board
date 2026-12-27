// A1: search without `project` walks every board; `limit` is one budget for the whole
// answer. A2: the board snapshot carries lastActor (a read-only timeline projection) and
// a write that sends it is refused instead of silently dropped.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import "./_ts-hooks.mjs";
import { startTestServer } from "../helpers/server.mjs";

// 既存の孤立成果物（card_id NULL）を fixture にするときだけ repos 直書きでシードする。
async function seedOrphan(home, projectId, title, extra = {}) {
  const { openDb, closeDb } = await import("../../src/persistence/db.ts");
  const { DB_FILE } = await import("../../src/shared/constants.ts");
  const { createDeliverable } = await import("../../src/persistence/repos.ts");
  const db = openDb(path.join(home, DB_FILE));
  try { return createDeliverable(db, { projectId, title, ...extra }, "test"); }
  finally { closeDb(db); }
}

test("search: project is optional and the limit spans all boards", async (t) => {
  const { call } = await startTestServer(t, "kb-a1-");
  assert.equal((await call("POST", "/api/projects", { slug: "alpha" })).status, 201);
  assert.equal((await call("POST", "/api/projects", { slug: "beta" })).status, 201);

  // Four matches in alpha, one in beta. A per-board limit of 2 would return 2 hits and hide
  // beta entirely; the global limit of 3 must come from the merged, sorted set.
  for (const title of ["needle one", "needle two", "needle three", "needle four"]) {
    assert.equal((await call("POST", "/api/cards", { project: "alpha", title })).status, 201);
  }
  assert.equal((await call("POST", "/api/cards", { project: "beta", title: "needle beta" })).status, 201);

  const all = await call("GET", "/api/search?q=needle");
  assert.equal(all.status, 200);
  assert.equal(all.data.hits.length, 5, "no project means every board");
  assert.deepEqual([...new Set(all.data.hits.map(h => h.projectId))].sort(), ["alpha", "beta"]);
  assert.ok(all.data.hits.every(h => typeof h.projectId === "string" && h.projectId !== ""));

  const limited = await call("GET", "/api/search?q=needle&limit=3");
  assert.equal(limited.data.hits.length, 3);
  const ids = new Set(limited.data.hits.map(h => `${h.projectId}#${h.id}`));
  assert.equal(ids.size, 3, "the slice keeps distinct hits");

  // #<id> is an id lookup and ids are per board, so the same number answers twice.
  const byId = await call("GET", "/api/search?q=%231");
  assert.deepEqual(byId.data.hits.map(h => h.projectId).sort(), ["alpha", "beta"]);

  // An explicit project still narrows to that board; an unknown one is still 404.
  const one = await call("GET", "/api/search?q=needle&project=beta");
  assert.deepEqual(one.data.hits.map(h => h.projectId), ["beta"]);
  assert.equal((await call("GET", "/api/search?q=needle&project=nope")).status, 404);
});

test("board: cards carry lastActor and the API refuses it on writes", async (t) => {
  const { call } = await startTestServer(t, "kb-a2-");
  await call("POST", "/api/projects", { slug: "actor" });
  const created = await call("POST", "/api/cards", { project: "actor", title: "watched" });
  assert.equal(created.status, 201);
  const id = created.data.card.id;

  // The HTTP layer writes as "ui"; the repository default would be "system".
  let board = await call("GET", "/api/board?project=actor");
  assert.equal(board.data.cards[0].lastActor, "ui");

  await call("POST", `/api/cards/actor/${id}/move`, { columnId: "doing", version: created.data.card.version });
  board = await call("GET", "/api/board?project=actor");
  const moved = board.data.cards.find(c => c.id === id);
  assert.equal(moved.columnId, "doing");
  assert.equal(moved.lastActor, "ui", "the newest event wins");

  // A card that never saw an event (only possible outside the repo) reads as null, so the
  // field's type is `string | null` and never `undefined` in a snapshot.
  assert.equal(typeof moved.lastActor, "string");

  const bogusPatch = await call("PATCH", `/api/cards/actor/${id}`, { version: moved.version, lastActor: "me" });
  assert.equal(bogusPatch.status, 422);
  assert.equal(bogusPatch.json.error.code, "VALIDATION");
  assert.equal(bogusPatch.json.error.details.field, "lastActor");

  const bogusCreate = await call("POST", "/api/cards", { project: "actor", title: "x", lastActor: "me" });
  assert.equal(bogusCreate.status, 422);

  // Nothing was written by the rejected calls.
  const after = await call("GET", "/api/board?project=actor");
  assert.equal(after.data.cards.length, 1);
  assert.equal(after.data.cards[0].title, "watched");
});

// Deliverable search reads kind, meta.userComment and the linked card's title; an orphan
// deliverable has no card fields to match on. The card number is not a deliverable field:
test("search: deliverables match kind, userComment and linked card title", async (t) => {
  const { call, home } = await startTestServer(t, "kb-search-deliv-");
  assert.equal((await call("POST", "/api/projects", { slug: "srch" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "srch", title: "ログイン画面の実装" });
  assert.equal(card.status, 201);
  const cardId = card.data.card.id;
  const made = await call("POST", "/api/deliverables", {
    project: "srch", title: "shot.png", ref: "/tmp/shot.png", kind: "image", cardId,
    meta: { userComment: "配色をもう少し明るく" },
  });
  assert.equal(made.status, 201);
  const dId = made.data.deliverable.id;
  const orphan = await seedOrphan(home, "srch", "孤立.png", { kind: "file" });

  const hitsFor = async (q) => (await call("GET", `/api/search?project=srch&q=${encodeURIComponent(q)}`)).data.hits;
  const hit = (hits, id) => hits.find(x => x.type === "deliverable" && x.id === id);

  assert.ok(hit(await hitsFor("ログイン画面"), dId), "linked card title finds the deliverable");
  assert.ok(hit(await hitsFor("image"), dId), "kind finds the deliverable");
  assert.ok(hit(await hitsFor("明るく"), dId), "meta.userComment finds the deliverable");
  // `#id` is an exact id lookup: a card number must not catch its deliverables by prefix (#1 vs #17).
  const card2 = await call("POST", "/api/cards", { project: "srch", title: "もう一枚のカード" });
  const made2 = await call("POST", "/api/deliverables", { project: "srch", title: "b.png", ref: "/tmp/b.png", kind: "image", cardId: card2.data.card.id });
  const hitsCard2 = await hitsFor(`#${card2.data.card.id}`);
  assert.ok(hitsCard2.some(h => h.type === "card" && h.id === card2.data.card.id), "card number finds the card");
  assert.ok(!hit(hitsCard2, made2.data.deliverable.id), "deliverable does not answer to the card number");

  const linkedHits = await hitsFor("ログイン画面");
  assert.ok(!hit(linkedHits, orphan.id), "orphan has no card title to match");
  assert.ok(hit(await hitsFor("孤立"), orphan.id), "orphan is still findable by its own title");
});

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64");

test("search: verdict text, session/commit and attachment names find their owners", async (t) => {
  const { call, base, run } = await startTestServer(t, "kb-search-extra-");
  assert.equal((await call("POST", "/api/projects", { slug: "sx" })).status, 201);
  const card = await call("POST", "/api/cards", { project: "sx", title: "判定つきカード", labels: ["review:qa", "retake"] });
  assert.equal(card.status, 201);
  const cardId = card.data.card.id;
  const patched = await call("PATCH", "/api/cards/sx/" + cardId, {
    version: card.data.card.version, sessionId: "sess-xyz", commit: "abc123def",
  });
  assert.equal(patched.status, 200);
  const made = await call("POST", "/api/deliverables", {
    project: "sx", title: "review.png", ref: "/tmp/review.png", kind: "image", cardId,
    meta: { verdict: "retake" },
  });
  assert.equal(made.status, 201);
  const dId = made.data.deliverable.id;

  const upload = async (urlPath) => {
    const res = await fetch(base + urlPath, {
      method: "POST",
      headers: { authorization: "Bearer " + run.token, "content-type": "image/png" },
      body: PNG,
    });
    return { status: res.status, data: (await res.json()).data };
  };
  assert.equal((await upload("/api/attachments?project=sx&cardId=" + cardId + "&name=hero-banner.png")).status, 201);
  assert.equal((await upload("/api/attachments?project=sx&deliverableId=" + dId + "&name=deliv-shot.png")).status, 201);

  const hitsFor = async (q) => (await call("GET", "/api/search?project=sx&q=" + encodeURIComponent(q))).data.hits;
  const hasCard = hits => hits.some(h => h.type === "card" && h.id === cardId);
  const hasDeliv = hits => hits.some(h => h.type === "deliverable" && h.id === dId);

  const retakeHits = await hitsFor("要修正");
  assert.ok(hasCard(retakeHits), "card label retake matches 要修正");
  assert.ok(hasDeliv(retakeHits), "deliverable meta.verdict retake matches 要修正");
  assert.ok(hasDeliv(await hitsFor("retake")), "deliverable also matches the verdict code");
  assert.ok(!hasDeliv(await hitsFor("未判定")), "an unjudged verdict is not a search term");

  assert.ok(hasCard(await hitsFor("sess-xyz")), "card sessionId matches");
  assert.ok(hasCard(await hitsFor("abc123def")), "card commit matches");

  assert.ok(hasCard(await hitsFor("hero-banner")), "card attachment name matches the card");
  assert.ok(hasDeliv(await hitsFor("deliv-shot")), "deliverable attachment name matches the deliverable");
});
