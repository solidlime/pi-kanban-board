// Review-board API (plans/REQUEST_REALTIME_SYNC.md §1-3): the label read filter, the
// by-label PATCH, and the SSE feed. Every assertion is over HTTP, on a temp home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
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

/** Reads an SSE body until the needle shows up, or fails the test on the timeout. */
async function readUntil(reader, needle, timeoutMs = 3000) {
  const dec = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  while (!buf.includes(needle)) {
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
