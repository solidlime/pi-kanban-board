// Review-board API (plans/REQUEST_REALTIME_SYNC.md §1-3): the label read filter, the
// by-label PATCH, and the SSE feed. Every assertion is over HTTP, on a temp home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import "./_ts-hooks.mjs";
const { executeInit, planInit } = await import("../../src/persistence/init.ts");
const { startServer } = await import("../../src/api/start.ts");

async function tempHome(prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  return path.join(dir, ".pi", "kanban");
}

async function initializedServer(t, opts = { auth: true }) {
  const home = await tempHome("kb-sync-");
  await executeInit(planInit(new Date(), home), { confirmed: true });
  const run = await startServer({ home, port: 0, ...opts });
  t.after(() => run.close());
  const base = run.url.replace(/\/$/, "");
  const call = async (method, p, body, token = run.token) => {
    const res = await fetch(base + p, {
      method,
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: "Bearer " + token } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { run, base, call };
}

/** A board with two review cards under one run label, plus one unrelated card. */
async function seededBoard(call) {
  assert.equal((await call("POST", "/api/projects", { name: "sync" })).status, 201);
  const first = await call("POST", "/api/cards", {
    project: "sync", title: "sz3_a", labels: ["run:a", "review:sz3", "retake"], body: "",
  });
  const second = await call("POST", "/api/cards", {
    project: "sync", title: "sz3_b", labels: ["run:b", "review:sz3"],
  });
  const other = await call("POST", "/api/cards", { project: "sync", title: "plain" });
  return { first: first.json.data.card, second: second.json.data.card, other: other.json.data.card };
}

const byLabel = (label, project = "sync") => "/api/cards/by-label/" + encodeURIComponent(label) + "?project=" + project;

/** Reads an SSE body until the needle (or every one of them) shows up, or fails on the timeout. */
async function readUntil(reader, needle, timeoutMs = 3000) {
  const dec = new TextDecoder();
  const needles = Array.isArray(needle) ? needle : [needle];
  const seen = () => needles.every((n) => buf.includes(n));
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  while (!seen()) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("timeout waiting for " + needle + " in " + JSON.stringify(buf));
    const chunk = await Promise.race([
      reader.read(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("read timed out waiting for " + needle + " in " + JSON.stringify(buf))), left)),
    ]);
    if (chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
  }
  return buf;
}

test("GET /api/cards: cards of a board, optionally narrowed by one label", async (t) => {
  const { call } = await initializedServer(t);
  const { first } = await seededBoard(call);

  const all = await call("GET", "/api/cards?project=sync");
  assert.equal(all.status, 200);
  assert.equal(all.json.data.cards.length, 3, "no label means the whole board");

  const one = await call("GET", "/api/cards?project=sync&label=" + encodeURIComponent("run:a"));
  assert.equal(one.status, 200);
  assert.deepEqual(one.json.data.cards.map((c) => c.id), [first.id], "only the card carrying the label");

  const none = await call("GET", "/api/cards?project=sync&label=nope");
  assert.equal(none.status, 200);
  assert.deepEqual(none.json.data.cards, [], "an unknown label is an empty list, not a 404");

  assert.equal((await call("GET", "/api/cards")).status, 400, "project is required");
  assert.equal((await call("GET", "/api/cards?project=sync&label=" + "x".repeat(65))).status, 422, "a label longer than the cap is a request error");
});

test("PATCH /api/cards/by-label: the label swap and body land under the optimistic lock", async (t) => {
  const { call } = await initializedServer(t);
  const { first } = await seededBoard(call);

  const res = await call("PATCH", byLabel("run:a"), {
    labels_add: ["pass"], labels_remove: ["retake"], body: "ok by the reviewer", version: first.version,
  });
  assert.equal(res.status, 200);
  const card = res.json.data.card;
  assert.equal(card.id, first.id);
  assert.equal(card.version, first.version + 1);
  assert.deepEqual(card.labels, ["run:a", "review:sz3", "pass"], "removed first, then added, human fields untouched");
  assert.equal(card.body, "ok by the reviewer");
  assert.equal(card.title, "sz3_a", "the title is not the page's to change");

  const reread = await call("GET", "/api/cards?project=sync&label=pass");
  assert.deepEqual(reread.json.data.cards.map((c) => c.id), [first.id], "and it is readable back through the same filter");
});

test("PATCH /api/cards/by-label: no match, two matches, stale version, unknown field, missing version", async (t) => {
  const { call } = await initializedServer(t);
  const { first } = await seededBoard(call);

  const missing = await call("PATCH", byLabel("run:zzz"), { labels_add: ["pass"], version: 1 });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, "NOT_FOUND");

  // "review:sz3" is on two cards: a page cannot say which one it means.
  const ambiguous = await call("PATCH", byLabel("review:sz3"), { labels_add: ["pass"], version: 1 });
  assert.equal(ambiguous.status, 409);
  assert.equal(ambiguous.json.error.code, "CONFLICT");
  assert.equal(ambiguous.json.error.details.ids.length, 2);

  const stale = await call("PATCH", byLabel("run:a"), { labels_add: ["pass"], version: first.version + 7 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, "STALE_VERSION");

  const unknown = await call("PATCH", byLabel("run:a"), { title: "hijack", version: first.version });
  assert.equal(unknown.status, 422);
  assert.equal(unknown.json.error.details.field, "title");

  const noVersion = await call("PATCH", byLabel("run:a"), { labels_add: ["pass"] });
  assert.equal(noVersion.status, 422);

  const contradictory = await call("PATCH", byLabel("run:a"), {
    labels_add: ["retake"], labels_remove: ["retake"], version: first.version,
  });
  assert.equal(contradictory.status, 422);

  const after = await call("GET", "/api/cards?project=sync&label=run:a");
  assert.equal(after.json.data.cards[0].version, first.version, "every rejected write left the card alone");
});

test("GET /api/events/stream: a by-label write reaches an open stream as card_changed", async (t) => {
  const { run, base, call } = await initializedServer(t);
  const { first } = await seededBoard(call);

  const ac = new AbortController();
  t.after(() => ac.abort());
  const res = await fetch(base + "/api/events/stream?project=sync", {
    headers: { authorization: "Bearer " + run.token }, signal: ac.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const reader = res.body.getReader();
  const opened = await readUntil(reader, ":connected");
  assert.match(opened, /retry: 3000/);

  await call("PATCH", byLabel("run:a"), { labels_add: ["pass"], labels_remove: ["retake"], body: "ok", version: first.version });
  const wire = await readUntil(reader, "card_changed");
  assert.match(wire, /event: card_changed/);
  const data = JSON.parse(wire.slice(wire.indexOf("data: ") + 6).split("\n")[0]);
  assert.equal(data.project, "sync");
  assert.equal(data.id, first.id);
  assert.equal(data.kind, "card.updated");
  assert.equal(data.version, first.version + 1);
  assert.deepEqual(data.fields.sort(), ["body", "labels"]);
  assert.equal(data.actor, "ui");
  ac.abort();
});

test("GET /api/events/stream: since=0 replays the backlog, and a bad since is a 400", async (t) => {
  const { run, base, call } = await initializedServer(t);
  await seededBoard(call);

  const ac = new AbortController();
  t.after(() => ac.abort());
  const res = await fetch(base + "/api/events/stream?project=sync&since=0", {
    headers: { authorization: "Bearer " + run.token }, signal: ac.signal,
  });
  const reader = res.body.getReader();
  const wire = await readUntil(reader, "card.created");
  assert.match(wire, /"kind":"card.created"/);
  ac.abort();

  assert.equal((await call("GET", "/api/events/stream?project=sync&since=-1", null)).status, 400);
  assert.equal((await call("GET", "/api/events/stream?project=sync&since=", null)).status, 400, "a bare since= is not a 0");
  assert.equal((await call("GET", "/api/events/stream?since=0", null)).status, 400, "project is required");
});

test("a malformed body to by-label is a 400 and the server keeps answering", async (t) => {
  const { run, base, call } = await initializedServer(t);
  await seededBoard(call);

  const res = await fetch(base + byLabel("run:a"), {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: "Bearer " + run.token },
    body: "{not json",
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "BAD_REQUEST");

  assert.equal((await call("GET", "/api/meta")).status, 200, "the same process still answers");
});


const ids = (res) => res.json.data.cards.map((c) => c.id);

test("GET /api/cards: 繰り返し label は AND、カンマはリテラル", async (t) => {
  const { call } = await initializedServer(t);
  const { first, second } = await seededBoard(call);

  const and = await call("GET", "/api/cards?project=sync&label=review:sz3&label=retake");
  assert.equal(and.status, 200);
  assert.deepEqual(ids(and), [first.id], "two labels intersect");

  const wide = await call("GET", "/api/cards?project=sync&label=review:sz3&label=run:b");
  assert.deepEqual(ids(wide), [second.id], "the other intersection of the same pair");

  const single = await call("GET", "/api/cards?project=sync&label=review:sz3");
  assert.equal(ids(single).length, 2, "one label still means the union-free filter it always did");

  const comma = await call("GET", "/api/cards?project=sync&label=" + encodeURIComponent("review:sz3,retake"));
  assert.deepEqual(ids(comma), [], "a comma is part of the label, never a separator");

  assert.equal((await call("GET", "/api/cards?project=sync&label=")).status, 422, "an empty label is a request error");
  assert.equal((await call("GET", "/api/cards?project=sync&label=nope&label=also-nope")).status, 200);
});

test("GET /api/cards: column と columnId はどちらでも同じ絞り込み", async (t) => {
  const { call } = await initializedServer(t);
  const { first } = await seededBoard(call);

  const moved = await call("POST", "/api/cards/sync/" + first.id + "/move", { columnId: "done", version: first.version });
  assert.equal(moved.status, 200);

  assert.deepEqual(ids(await call("GET", "/api/cards?project=sync&column=done")), [first.id], "column=");
  assert.deepEqual(ids(await call("GET", "/api/cards?project=sync&columnId=done")), [first.id], "columnId=");
  assert.equal(ids(await call("GET", "/api/cards?project=sync&column=todo")).length, 2, "the rest stayed put");

  const both = await call("GET", "/api/cards?project=sync&column=done&columnId=todo");
  assert.deepEqual(ids(both), [first.id], "column wins when a caller sends both");

  const unknown = await call("GET", "/api/cards?project=sync&column=nope");
  assert.equal(unknown.status, 200);
  assert.deepEqual(ids(unknown), [], "an unknown column is an empty list, not a validation error");

  assert.equal(ids(await call("GET", "/api/cards?project=sync&column=")).length, 3, "an empty column is no filter");

  const crossed = await call("GET", "/api/cards?project=sync&label=review:sz3&column=done");
  assert.deepEqual(ids(crossed), [first.id], "label and column compose");
});

test("GET /api/cards: updatedSince は差分ポーリングのカーソル", async (t) => {
  const { call } = await initializedServer(t);
  await seededBoard(call);

  const future = new Date(Date.now() + 3600_000).toISOString();
  assert.deepEqual(ids(await call("GET", "/api/cards?project=sync&updatedSince=" + encodeURIComponent(future))), [],
    "a future cursor sees nothing");

  const past = new Date(Date.now() - 3600_000).toISOString();
  assert.equal(ids(await call("GET", "/api/cards?project=sync&updatedSince=" + encodeURIComponent(past))).length, 3,
    "a past cursor sees the whole board");

  const bad = await call("GET", "/api/cards?project=sync&updatedSince=nope");
  assert.equal(bad.status, 422);
  assert.equal(bad.json.error.code, "VALIDATION");
});

test("PATCH by-label apply_all: 全一致カードに同じパッチ、version 不一致は skipped", async (t) => {
  const { call } = await initializedServer(t);
  const { first, second, other } = await seededBoard(call);

  const bad = await call("PATCH", byLabel("review:sz3"), { labels_add: ["bulk:test"], apply_all: "yes" });
  assert.equal(bad.status, 422);
  assert.equal(bad.json.error.details.field, "apply_all");

  // Without the switch the ambiguity 409 is untouched.
  assert.equal((await call("PATCH", byLabel("review:sz3"), { labels_add: ["bulk:test"], version: 1 })).status, 409);

  const bulk = await call("PATCH", byLabel("review:sz3"), { labels_add: ["bulk:test"], apply_all: true });
  assert.equal(bulk.status, 200);
  assert.deepEqual(bulk.json.data.updated.map((u) => u.id).sort(), [first.id, second.id].sort());
  assert.deepEqual(bulk.json.data.skipped, []);
  assert.deepEqual(bulk.json.data.updated.map((u) => u.version), [first.version + 1, second.version + 1],
    "each card bumps exactly once");
  assert.deepEqual(ids(await call("GET", "/api/cards?project=sync&label=bulk:test")).sort(), [first.id, second.id].sort(),
    "and the label landed on both");
  assert.deepEqual(ids(await call("GET", "/api/cards?project=sync&label=bulk:test&label=run:b")), [second.id],
    "the bulk write is readable through the AND filter too");

  // Move one card on, then pin the batch to the version the other still has.
  const bumped = await call("PATCH", byLabel("run:a"), { labels_add: ["touched"], version: first.version + 1 });
  assert.equal(bumped.status, 200);
  assert.equal(bumped.json.data.card.version, first.version + 2);

  const partial = await call("PATCH", byLabel("bulk:test"), {
    labels_remove: ["bulk:test"], apply_all: true, version: first.version + 1,
  });
  assert.equal(partial.status, 200);
  assert.deepEqual(partial.json.data.updated.map((u) => u.id), [second.id], "the card still at the pinned version took it");
  assert.deepEqual(partial.json.data.skipped, [first.id], "the card that moved on is reported, not written");
  assert.deepEqual(ids(await call("GET", "/api/cards?project=sync&label=bulk:test")), [first.id],
    "the skipped card kept the label");
  assert.deepEqual(ids(await call("GET", "/api/cards?project=sync&label=run:b")), [second.id]);
  assert.deepEqual(other.labels ?? [], [], "a card that never matched is untouched");

  const miss = await call("PATCH", byLabel("run:zzz"), { labels_add: ["x"], apply_all: true });
  assert.equal(miss.status, 404, "a bulk write never creates");
  assert.equal(miss.json.error.code, "NOT_FOUND");
});

test("GET /api/events/stream: 一括 PATCH はカードごとに card_changed を流す", async (t) => {
  const { run, base, call } = await initializedServer(t);
  const { first, second } = await seededBoard(call);

  const ac = new AbortController();
  t.after(() => ac.abort());
  const res = await fetch(base + "/api/events/stream?project=sync", {
    headers: { authorization: "Bearer " + run.token }, signal: ac.signal,
  });
  const reader = res.body.getReader();
  await readUntil(reader, ":connected");

  const bulk = await call("PATCH", byLabel("review:sz3"), { labels_add: ["bulk:test"], apply_all: true });
  assert.equal(bulk.json.data.updated.length, 2);
  const wire = await readUntil(reader, ['"id":' + first.id, '"id":' + second.id]);
  assert.equal((wire.match(/event: card_changed/g) ?? []).length, 2, "one event per card, not one per request");
  for (const chunk of wire.split("data: ").slice(1)) {
    const event = JSON.parse(chunk.split("\n")[0]);
    assert.equal(event.kind, "card.updated");
    assert.deepEqual(event.fields, ["labels"]);
  }
  ac.abort();
});

test("PATCH by-label ref: 書ける・消せる・配信される", async (t) => {
  const { call } = await initializedServer(t);
  const { first, second } = await seededBoard(call);

  const dir = await mkdtemp(path.join(tmpdir(), "kb-ref-"));
  const clip = path.join(dir, "clip.mp4");
  await writeFile(clip, "not really a video");

  assert.equal((await call("GET", "/api/cards/sync/" + second.id + "/ref-file")).status, 404, "no ref, no bytes");

  const wrote = await call("PATCH", byLabel("run:a"), { ref: clip, version: first.version });
  assert.equal(wrote.status, 200);
  assert.equal(wrote.json.data.card.ref, clip);
  const reread = await call("GET", "/api/cards?project=sync&label=run:a");
  assert.equal(reread.json.data.cards[0].ref, clip, "the ref survives a round trip");

  const served = await call("GET", "/api/cards/sync/" + first.id + "/ref-file");
  assert.equal(served.status, 200);
  assert.equal(served.text, "not really a video");
  assert.match(served.headers.get("content-type"), /video\/mp4/);
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");

  // A bulk write sets the same ref on every match.
  const bulk = await call("PATCH", byLabel("review:sz3"), { ref: clip, apply_all: true });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.json.data.updated.length, 2);
  assert.equal((await call("GET", "/api/cards/sync/" + second.id + "/ref-file")).status, 200);

  const cleared = await call("PATCH", byLabel("run:a"), { ref: null, version: first.version + 2 });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.data.card.ref ?? null, null, "null clears the ref");
  assert.equal((await call("GET", "/api/cards/sync/" + first.id + "/ref-file")).status, 404, "so the bytes are gone again");

  const blank = await call("PATCH", byLabel("run:b"), { ref: "  ", version: second.version + 1 });
  assert.equal(blank.json.data.card.ref ?? null, null, "an empty string clears it too");
});
