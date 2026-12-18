// v2 extras over the wire: columns/saved views/templates/attachments/search/notifications/
// graph/overview/loop. Real server, temp home, temp DB — ~/.pi/kanban is never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import "./_ts-hooks.mjs";

const { executeInit, planInit } = await import("../../src/persistence/init.ts");
const { startServer } = await import("../../src/api/start.ts");

// 1x1 transparent PNG. The upload path sniffs magic bytes, so the fixture has to be real.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64");

async function server(t, startOpts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "kb-extras-"));
  const home = path.join(dir, ".pi", "kanban");
  await executeInit(planInit(new Date(), home), { confirmed: true });
  const run = await startServer({ home, port: 0, ...startOpts });
  t.after(() => run.close());
  const base = run.url.replace(/\/$/, "");

  const call = async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), authorization: `Bearer ${run.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* binary or html */ }
    return { status: res.status, json, text, data: json?.data, headers: res.headers };
  };
  const upload = async (p, bytes) => {
    const res = await fetch(base + p, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", authorization: `Bearer ${run.token}` },
      body: bytes,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, data: json?.data };
  };
  const getBytes = async (p, extra = {}) => {
    const res = await fetch(base + p, { headers: { authorization: `Bearer ${run.token}`, ...extra } });
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
  };
  const getText = async (p) => {
    const r = await getBytes(p);
    return { ...r, text: r.bytes.toString("utf8") };
  };
  return { run, base, home, call, upload, getBytes, getText };
}

test("meta advertises the new capabilities and schema v6", async (t) => {
  const { call } = await server(t);
  const meta = (await call("GET", "/api/meta")).data;
  assert.equal(meta.schemaVersion, 9);
  for (const cap of ["columns.update", "views", "templates", "attachments", "search", "notifications", "graph", "overview", "loop"]) {
    assert.ok(meta.capabilities.includes(cap), `missing capability ${cap}`);
  }
});

test("columns: wip limit and name are editable, bad values are rejected", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "cols" });

  const wip = await call("PATCH", "/api/columns/cols/doing", { wipLimit: 1 });
  assert.equal(wip.status, 200);
  assert.equal(wip.data.column.wipLimit, 1);

  const renamed = await call("PATCH", "/api/columns/cols/doing", { name: "In Progress" });
  assert.equal(renamed.data.column.name, "In Progress");
  assert.equal(renamed.data.column.wipLimit, 1, "a partial patch keeps the other field");

  assert.equal((await call("PATCH", "/api/columns/cols/doing", { wipLimit: -1 })).status, 422);
  assert.equal((await call("PATCH", "/api/columns/cols/doing", { wipLimit: 1.5 })).status, 422);
  assert.equal((await call("PATCH", "/api/columns/cols/doing", { name: "   " })).status, 422);
  assert.equal((await call("PATCH", "/api/columns/cols/nope", { wipLimit: 1 })).status, 404);
  assert.equal((await call("PATCH", "/api/columns/nope/todo", { wipLimit: 1 })).status, 404);

  // null clears the limit again
  const cleared = await call("PATCH", "/api/columns/cols/doing", { wipLimit: null });
  assert.equal(cleared.data.column.wipLimit, null);

  // the timeline records the change (it is a board event, not a silent UPDATE)
  const events = (await call("GET", "/api/timeline?project=cols")).data.events;
  assert.ok(events.some((e) => e.kind === "board.column.updated"));
});

test("saved views: create, list, rename, duplicate name 409, delete", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "views" });

  const created = await call("POST", "/api/views", { project: "views", name: "mine", query: { q: "bug" } });
  assert.equal(created.status, 201);
  assert.equal(created.data.view.name, "mine");
  assert.deepEqual(created.data.view.query, { q: "bug" });

  assert.equal((await call("POST", "/api/views", { project: "views", name: "  " })).status, 422);
  assert.equal((await call("POST", "/api/views", { project: "nope", name: "x" })).status, 404);
  assert.equal((await call("POST", "/api/views", { project: "views", name: "mine" })).status, 409, "names are unique per board");

  const listed = (await call("GET", "/api/views?project=views")).data.views;
  assert.equal(listed.length, 1);

  const renamed = await call("PATCH", `/api/views/views/${created.data.view.id}`, { name: "ours" });
  assert.equal(renamed.data.view.name, "ours");

  const second = await call("POST", "/api/views", { project: "views", name: "other" });
  assert.equal((await call("PATCH", `/api/views/views/${second.data.view.id}`, { name: "ours" })).status, 409);

  assert.equal((await call("DELETE", `/api/views/views/${created.data.view.id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/views/views/${created.data.view.id}`)).status, 404);
  assert.equal((await call("GET", "/api/views?project=views")).data.views.length, 1);
});

test("templates: create, instantiate into a card, reject an unknown column, delete", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "tpl" });

  const made = await call("POST", "/api/templates", {
    project: "tpl", name: "bugfix", title: "fix: ", body: "- [ ] reproduce", columnId: "doing", priority: 3, labels: ["bug"],
  });
  assert.equal(made.status, 201);
  assert.equal(made.data.template.name, "bugfix");
  assert.deepEqual(made.data.template.labels, ["bug"]);

  assert.equal((await call("POST", "/api/templates", { project: "tpl", name: "bad", title: "x", columnId: "nope" })).status, 422);
  assert.equal((await call("POST", "/api/templates", { project: "tpl", name: "", title: "x" })).status, 422);

  const used = await call("POST", `/api/templates/tpl/${made.data.template.id}`, {});
  assert.equal(used.status, 201);
  assert.equal(used.data.card.title, "fix:", "titles are trimmed on the way in");
  assert.equal(used.data.card.columnId, "doing", "the template column wins when the body names none");
  assert.equal(used.data.card.priority, 3);

  const moved = await call("POST", `/api/templates/tpl/${made.data.template.id}`, { columnId: "todo" });
  assert.equal(moved.data.card.columnId, "todo", "an explicit column overrides the template");

  assert.equal((await call("POST", `/api/templates/tpl/${made.data.template.id}`, { columnId: "nope" })).status, 422);
  assert.equal((await call("POST", "/api/templates/tpl/999", {})).status, 404);

  assert.equal((await call("GET", "/api/templates?project=tpl")).data.templates.length, 1);
  assert.equal((await call("DELETE", `/api/templates/tpl/${made.data.template.id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/templates/tpl/${made.data.template.id}`)).status, 404);
});

test("attachments: png is stored and served with nosniff, html is 422", async (t) => {
  const { call, upload, getBytes, home } = await server(t);
  await call("POST", "/api/projects", { slug: "att" });
  const card = (await call("POST", "/api/cards", { project: "att", title: "has a picture" })).data.card;

  const up = await upload(`/api/attachments?project=att&cardId=${card.id}&name=screenshot.png`, PNG);
  assert.equal(up.status, 201, JSON.stringify(up.json));
  assert.equal(up.data.attachment.mime, "image/png");
  assert.equal(up.data.attachment.size, PNG.length);
  assert.equal(up.data.attachment.name, "screenshot.png");
  assert.equal(up.data.attachment.cardId, card.id);

  // the bytes are content-addressed under <home>/media/att
  const files = await readdir(path.join(home, "media", "att"));
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{32}\.png$/);

  const listed = (await call("GET", `/api/attachments?project=att&cardId=${card.id}`)).data.attachments;
  assert.equal(listed.length, 1);

  const id = up.data.attachment.id;
  const bytes = await getBytes(`/api/attachments/att/${id}`);
  assert.equal(bytes.status, 200);
  assert.equal(bytes.headers.get("content-type"), "image/png");
  assert.equal(bytes.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(bytes.bytes, PNG, "the stored bytes are served back unchanged");
  // #79: a deliverable whose ref is the attachment src serves the same bytes.
  const dv = await call("POST", "/api/deliverables", {
    project: "att", title: "screenshot.png", ref: up.data.attachment.src, cardId: card.id,
  });
  assert.equal(dv.status, 201, JSON.stringify(dv.json));
  const dvBytes = await getBytes(`/api/deliverables/att/${dv.data.deliverable.id}/file`);
  assert.equal(dvBytes.status, 200, "attachment-backed deliverable ref is servable");
  assert.deepEqual(dvBytes.bytes, PNG);
  assert.equal((await getBytes("/api/attachments/att/999")).status, 404);

  // A text file must not be stored: an uploaded text/html served from our origin is XSS.
  const bad = await upload(`/api/attachments?project=att&cardId=${card.id}&name=x.html`, Buffer.from("<script>alert(1)</script>"));
  assert.equal(bad.status, 422);
  assert.equal(bad.json.error.code, "VALIDATION");

  assert.equal((await upload("/api/attachments?project=att", PNG)).status, 400, "cardId or deliverableId is required");
  assert.equal((await upload(`/api/attachments?project=att&cardId=999`, PNG)).status, 404);

  assert.equal((await call("DELETE", `/api/attachments/att/${id}`)).status, 200);
  assert.equal((await call("GET", "/api/attachments?project=att")).data.attachments.length, 0);
  assert.equal((await call("DELETE", `/api/attachments/att/${id}`)).status, 404);
});

test("attachments: pdf, mp4, zip and markdown pass, and share the deliverable viewer", async (t) => {
  const { call, upload, getBytes, getText } = await server(t);
  await call("POST", "/api/projects", { slug: "att2" });
  const card = (await call("POST", "/api/cards", { project: "att2", title: "files" })).data.card;
  const up = (name, bytes) => upload(`/api/attachments?project=att2&cardId=${card.id}&name=${name}`, bytes);
  const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer<<>>\n%%EOF\n");

  const pdf = await up("paper.pdf", PDF);
  assert.equal(pdf.status, 201, JSON.stringify(pdf.json));
  assert.equal(pdf.data.attachment.mime, "application/pdf");

  const md = await up("notes.md", Buffer.from("# 見出し\n\n本文です。\n"));
  assert.equal(md.status, 201, JSON.stringify(md.json));
  assert.equal(md.data.attachment.mime, "text/markdown; charset=utf-8");

  const mp4 = await up("clip.mp4", Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(8)]));
  assert.equal(mp4.status, 201, JSON.stringify(mp4.json));
  assert.equal(mp4.data.attachment.mime, "video/mp4");

  const zip = await up("bundle.zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
  assert.equal(zip.status, 201, JSON.stringify(zip.json));
  assert.equal(zip.data.attachment.mime, "application/zip");

  // Bytes keep Range support, so a video can seek exactly like a deliverable file.
  const pdfId = pdf.data.attachment.id;
  const part = await getBytes(`/api/attachments/att2/${pdfId}`, { range: "bytes=0-3" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-3/${PDF.length}`);
  assert.equal(part.headers.get("content-disposition"), "inline; filename=\"paper.pdf\"");

  // /view is the deliverable wrapper: markdown becomes HTML, pdf becomes an iframe.
  const mdView = await getText(`/api/attachments/att2/${md.data.attachment.id}/view`);
  assert.equal(mdView.status, 200);
  assert.match(mdView.text, /<article class="md">/);
  const pdfView = await getText(`/api/attachments/att2/${pdfId}/view`);
  assert.match(pdfView.text, /<iframe src="\/api\/attachments\/att2\/\d+"/);

  // Nothing that would run as our own origin, and nothing we cannot sniff.
  assert.equal((await up("x.html", Buffer.from("<script>alert(1)</script>"))).status, 422);
  assert.equal((await up("x.shtml", Buffer.from("hello"))).status, 422, "a plain body needs an allowlisted name");
  assert.equal((await up("x.bin", Buffer.from([0, 1, 2, 3, 0xff, 0xfe]))).status, 422);

  // ANSI colour is normal in build logs; a UTF-16LE BOM is not an mp3 frame header.
  const log = await up("build.log", Buffer.from("\u001b[32mok\u001b[0m\n"));
  assert.equal(log.status, 201, JSON.stringify(log.json));
  assert.equal(log.data.attachment.mime, "text/plain; charset=utf-8");
  assert.equal((await up("bom.txt", Buffer.from([0xff, 0xfe, 0x41, 0x00]))).status, 422);

  const wav = await up("tone.wav", Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVEfmt "));
  assert.equal(wav.status, 201, JSON.stringify(wav.json));
  const wavView = await getText(`/api/attachments/att2/${wav.data.attachment.id}/view`);
  assert.match(wavView.text, /<audio class="media"/);
});

test("card ref: recorded on PATCH, cleared by null, survives a re-read", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "refs" });
  const card = (await call("POST", "/api/cards", { project: "refs", title: "ref me" })).data.card;
  assert.equal(card.ref, null);

  // PATCH is optimistic-locked: the current version has to come along.
  const set = await call("PATCH", `/api/cards/refs/${card.id}`, { ref: "/tmp/report.html", version: card.version });
  assert.equal(set.data.card.ref, "/tmp/report.html");
  const board = (await call("GET", "/api/board?project=refs")).data;
  assert.equal(board.cards[0].ref, "/tmp/report.html", "ref is persisted, not just echoed");

  const cleared = await call("PATCH", `/api/cards/refs/${card.id}`, { ref: null, version: set.data.card.version });
  assert.equal(cleared.data.card.ref, null);
});

test("search: title, body and #id hits, deliverables included", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "s" });
  const a = (await call("POST", "/api/cards", { project: "s", title: "Board renewal", body: "詳細: 期限は金曜" })).data.card;
  await call("POST", "/api/cards", { project: "s", title: "unrelated" });
  const d = (await call("POST", "/api/deliverables", { project: "s", title: "renewal mock", ref: "/tmp/mock.png", cardId: a.id })).data.deliverable;

  const byTitle = (await call("GET", "/api/search?project=s&q=renewal")).data.hits;
  assert.deepEqual(byTitle.map((h) => [h.type, h.id]).sort(), [["card", a.id], ["deliverable", d.id]].sort());
  assert.ok(byTitle.some((h) => h.type === "card" && h.columnId === "todo"), "card hits carry their column");
  assert.ok(byTitle.some((h) => h.type === "deliverable" && h.columnId === undefined), "deliverable hits carry none");

  const byBody = (await call("GET", "/api/search?project=s&q=金曜")).data.hits;
  assert.equal(byBody.length, 1);
  assert.equal(byBody[0].id, a.id);
  assert.match(byBody[0].snippet, /金曜/);

  const byId = (await call("GET", `/api/search?project=s&q=%23${a.id}`)).data.hits;
  assert.equal(byId[0].id, a.id, "an id query wins over substring matches");

  assert.deepEqual((await call("GET", "/api/search?project=s&q=")).data.hits, []);
  assert.deepEqual((await call("GET", "/api/search?project=s&q=zzz")).data.hits, []);
  assert.equal((await call("GET", "/api/search?project=nope&q=x")).status, 404);
});

test("notifications: overdue, blocked, deps, wip and acceptance all surface", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "n" });
  const overdue = (await call("POST", "/api/cards", { project: "n", title: "late", due: "2020-01-01" })).data.card;
  const blocked = (await call("POST", "/api/cards", { project: "n", title: "stuck", blockedReason: "waiting for review" })).data?.card;
  assert.ok(blocked, "POST /api/cards accepts blockedReason");
  assert.equal(blocked.blockedReason, "waiting for review");
  const blocker = (await call("POST", "/api/cards", { project: "n", title: "first" })).data.card;
  const dependent = (await call("POST", "/api/cards", { project: "n", title: "second" })).data.card;
  await call("POST", "/api/dependencies", { project: "n", fromCard: blocker.id, toCard: dependent.id });

  // a done card that still has unchecked acceptance items
  const accepted = (await call("POST", "/api/cards", { project: "n", title: "almost", body: "- [x] one\n- [ ] two" })).data.card;
  await call("POST", `/api/cards/n/${accepted.id}/move`, { columnId: "done", version: accepted.version });

  // wip: the limit is raised to two, two cards go in, then the limit drops below the count
  await call("PATCH", "/api/columns/n/doing", { wipLimit: 2 });
  await call("POST", "/api/cards", { project: "n", title: "in flight", columnId: "doing" });
  await call("POST", "/api/cards", { project: "n", title: "second flight", columnId: "doing" });
  assert.equal((await call("PATCH", "/api/columns/n/doing", { wipLimit: 1 })).data.column.wipLimit, 1,
    "lowering the limit under existing cards is allowed — it is an alert, not a delete");

  const items = (await call("GET", "/api/notifications?project=n")).data.notifications;
  const kinds = new Set(items.map((i) => i.kind));
  for (const kind of ["overdue", "blocked", "deps", "wip", "acceptance"]) {
    assert.ok(kinds.has(kind), `missing ${kind}; got ${[...kinds].join(",")}`);
  }
  const overdueItem = items.find((i) => i.kind === "overdue");
  assert.equal(overdueItem.cardId, overdue.id);
  assert.equal(overdueItem.level, "danger");
  assert.match(overdueItem.detail, /2020-01-01/);
  assert.equal(items.find((i) => i.kind === "blocked").cardId, blocked.id);
  assert.equal(items.find((i) => i.kind === "deps").cardId, dependent.id);
  assert.equal(items.find((i) => i.kind === "wip").columnId, "doing");
  assert.equal(items.find((i) => i.kind === "acceptance").cardId, accepted.id);
  assert.match(items.find((i) => i.kind === "acceptance").detail, /1\/2/);

  // danger sorts before warn, warn before info
  const ranks = items.map((i) => ({ danger: 0, warn: 1, info: 2 })[i.level]);
  assert.deepEqual(ranks, [...ranks].sort((x, y) => x - y));

  // no project filter = every board
  const all = (await call("GET", "/api/notifications")).data.notifications;
  assert.ok(all.length >= items.length);
});

test("graph: layers follow the blocker chain", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "g" });
  const a = (await call("POST", "/api/cards", { project: "g", title: "a" })).data.card;
  const b = (await call("POST", "/api/cards", { project: "g", title: "b" })).data.card;
  const c = (await call("POST", "/api/cards", { project: "g", title: "c" })).data.card;
  await call("POST", "/api/dependencies", { project: "g", fromCard: a.id, toCard: b.id });
  await call("POST", "/api/dependencies", { project: "g", fromCard: b.id, toCard: c.id });

  const layout = (await call("GET", "/api/graph?project=g")).data;
  assert.equal(layout.layers, 3);
  assert.deepEqual(layout.nodes.map((n) => [n.id, n.layer]), [[a.id, 0], [b.id, 1], [c.id, 2]]);
  assert.deepEqual(layout.edges, [{ from: a.id, to: b.id }, { from: b.id, to: c.id }]);
  assert.equal(layout.nodes.find((n) => n.id === c.id).blocked, true, "c waits on an open b");
  assert.equal(layout.nodes.find((n) => n.id === a.id).blocked, false);

  // closing a blocker in the middle still leaves c waiting on b, which now waits on nobody open
  await call("POST", `/api/cards/g/${a.id}/move`, { columnId: "done", version: a.version });
  const after = (await call("GET", "/api/graph?project=g")).data;
  assert.equal(after.nodes.find((n) => n.id === b.id).blocked, false);
  assert.equal(after.nodes.find((n) => n.id === a.id).closed, true);
  assert.equal((await call("GET", "/api/graph?project=nope")).status, 404);
});

test("overview: one row per board with ready/blocked/wip/overdue counts", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "o1" });
  await call("POST", "/api/projects", { slug: "o2" });
  const a = (await call("POST", "/api/cards", { project: "o1", title: "a", due: "2020-01-01" })).data.card;
  const b = (await call("POST", "/api/cards", { project: "o1", title: "b" })).data.card;
  await call("POST", "/api/dependencies", { project: "o1", fromCard: a.id, toCard: b.id });
  await call("PATCH", "/api/columns/o1/todo", { wipLimit: 1 });

  const rows = (await call("GET", "/api/overview")).data.projects;
  assert.deepEqual(rows.map((r) => r.projectId), ["o1", "o2"]);
  const o1 = rows.find((r) => r.projectId === "o1");
  assert.equal(o1.counts.total, 2);
  assert.equal(o1.counts.open, 2);
  assert.equal(o1.counts.done, 0);
  assert.equal(o1.counts.overdue, 1);
  assert.equal(o1.counts.blocked, 1, "b waits on an open a (a itself is only overdue)");
  assert.equal(o1.counts.wipOver, 1, "two cards in a column limited to one");
  assert.deepEqual(o1.columns.map((c) => c.id), ["todo", "doing", "done"]);
  assert.equal(o1.columns[0].count, 2);
  assert.equal(o1.columns[0].wipLimit, 1);
  const o2 = rows.find((r) => r.projectId === "o2");
  assert.equal(o2.counts.total, 0);
  assert.equal(o2.counts.ready, 0);
});

test("overview: doingCards carries DOING cards for the stale badge", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "ovs" });
  const c = (await call("POST", "/api/cards", { project: "ovs", title: "stuck" })).data.card;
  await call("POST", `/api/cards/ovs/${c.id}/move`, { columnId: "doing", version: c.version });
  const row = (await call("GET", "/api/overview")).data.projects.find((r) => r.projectId === "ovs");
  assert.deepEqual(row.doingCards.map((x) => x.id), [c.id]);
  assert.equal(row.doingCards[0].title, "stuck");
  assert.ok(row.doingCards[0].movedAt);
  assert.ok(row.doingCards[0].createdAt);
});

test("loop: tick moves the next TODO into DOING (WIP=1) and keeps running when the TODOs run out", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "lp" });
  const fresh = (await call("GET", "/api/loop?project=lp")).data.loop;
  assert.equal(fresh.status, "running", "a board is born started");
  assert.equal(fresh.nextCardId, null);
  assert.equal(fresh.ticks, 0);
  // An explicit stop is the only thing that halts the loop, and a halted loop refuses to tick.
  await call("POST", "/api/loop/stop", { project: "lp" });
  assert.equal((await call("POST", "/api/loop/tick", { project: "lp" })).status, 409, "tick needs a running loop");

  const started = (await call("POST", "/api/loop/start", { project: "lp" })).data.loop;
  assert.equal(started.status, "running");
  assert.ok(started.startedAt);

  const first = (await call("POST", "/api/cards", { project: "lp", title: "blocker" })).data.card;
  const second = (await call("POST", "/api/cards", { project: "lp", title: "waiter" })).data.card;

  // autoPick: the tick itself moves the named TODO into doing.
  const tick = (await call("POST", "/api/loop/tick", { project: "lp" })).data;
  assert.equal(tick.loop.status, "running");
  assert.equal(tick.loop.ticks, 1);
  assert.equal(tick.loop.nextCardId, first.id);
  assert.equal(tick.nextCard.title, "blocker");
  assert.equal(tick.moved.id, first.id);
  assert.equal(tick.moved.columnId, "doing");
  assert.equal(tick.moved.version, first.version + 1, "the move is a real card write");

  // WIP=1: doing is occupied, so the second tick names #2 as the candidate but moves nothing.
  const held = (await call("POST", "/api/loop/tick", { project: "lp" })).data;
  assert.equal(held.loop.status, "running");
  assert.equal(held.loop.nextCardId, second.id);
  assert.equal(held.moved, null);
  const inTodo = (await call("GET", "/api/board?project=lp")).data.cards.find((c) => c.id === second.id);
  assert.equal(inTodo.columnId, "todo", "#2 waits its turn");

  // Free the slot: the next tick moves #2.
  assert.equal((await call("POST", `/api/cards/lp/${first.id}/move`, { columnId: "done", version: tick.moved.version })).status, 200);
  const picked = (await call("POST", "/api/loop/tick", { project: "lp" })).data;
  assert.equal(picked.moved.id, second.id);
  assert.equal(picked.moved.columnId, "doing");

  // Nothing left in TODO -> the tick names nothing and the loop stays up: an empty board is
  // not a reason to stop, and it must not raise a 停止 notification either.
  assert.equal((await call("POST", `/api/cards/lp/${second.id}/move`, { columnId: "done", version: picked.moved.version })).status, 200);
  const empty = (await call("POST", "/api/loop/tick", { project: "lp" })).data;
  assert.equal(empty.loop.status, "running");
  assert.equal(empty.loop.nextCardId, null);
  assert.equal(empty.loop.haltReason, null);
  assert.equal(empty.nextCard, null);
  assert.equal(empty.moved, null);
  const quiet = (await call("GET", "/api/notifications?project=lp")).data.notifications;
  assert.equal(quiet.some((i) => i.kind === "loop"), false, "nothing to notify: the loop never stopped");

  // A stop someone asked for is still news.
  const stopped = (await call("POST", "/api/loop/stop", { project: "lp", reason: "done for today" })).data.loop;
  assert.equal(stopped.status, "halted");
  assert.equal(stopped.haltReason, "done for today");
  const items = (await call("GET", "/api/notifications?project=lp")).data.notifications;
  assert.ok(items.some((i) => i.kind === "loop"), "the manual stop is in the feed");

  // the timeline keeps the story
  const events = (await call("GET", "/api/timeline?project=lp")).data.events.map((e) => e.kind);
  assert.ok(events.includes("loop.resumed"));
  assert.ok(events.includes("loop.tick"));
  assert.ok(events.includes("loop.halted"));
  assert.equal((await call("GET", "/api/loop?project=nope")).status, 404);
});

test("loop: nextTickAt is lastTickAt + loopMs, and null when no supervisor runs", async (t) => {
  const quiet = await server(t);
  await quiet.call("POST", "/api/projects", { slug: "nt" });
  await quiet.call("POST", "/api/loop/start", { project: "nt" });
  await quiet.call("POST", "/api/cards", { project: "nt", title: "one" });
  const ticked = (await quiet.call("POST", "/api/loop/tick", { project: "nt" })).data.loop;
  assert.ok(ticked.lastTickAt, "the tick records when it ran");
  // loopMs 0: nothing will tick again, so there is no next tick to name.
  assert.equal((await quiet.call("GET", "/api/loop?project=nt")).data.loop.nextTickAt, null);

  const looped = await server(t, { loop: { intervalMs: 15000 }, wake: async () => {} });
  await looped.call("POST", "/api/projects", { slug: "nt" });
  await looped.call("POST", "/api/loop/start", { project: "nt" });
  await looped.call("POST", "/api/cards", { project: "nt", title: "one" });
  await looped.call("POST", "/api/loop/tick", { project: "nt" });
  const running = (await looped.call("GET", "/api/loop?project=nt")).data.loop;
  assert.equal(running.status, "running");
  assert.equal(Date.parse(running.nextTickAt), Date.parse(running.lastTickAt) + 15000);
});

test("card sessionId: writable on PATCH, \"\" clears it, and the picker lists no sessions yet", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "sess" });
  const created = await call("POST", "/api/cards", { project: "sess", title: "wake me" });
  const id = created.data.card.id;

  const sid = "0a1b2c3d-1111-2222-3333-444455556666";
  const patched = await call("PATCH", `/api/cards/sess/${id}`, { version: created.data.card.version, sessionId: sid });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.card.sessionId, sid);
  const cleared = await call("PATCH", `/api/cards/sess/${id}`, { version: patched.data.card.version, sessionId: "" });
  assert.equal(cleared.data.card.sessionId, null, "an empty string falls back to null");

  // The board's cwd is this repo, so real sessions may be listed: assert the shape, not the content.
  const sessions = await call("GET", "/api/sessions?project=sess");
  assert.equal(sessions.status, 200);
  assert.ok(Array.isArray(sessions.data.sessions));
  for (const s of sessions.data.sessions) {
    assert.match(s.id, /^[0-9a-f-]{36}$/);
    assert.equal(typeof s.name, "string");
    assert.ok(Date.parse(s.updatedAt));
  }
  const sorted = sessions.data.sessions.map(s => s.updatedAt);
  assert.deepEqual(sorted, [...sorted].sort().reverse(), "newest first");
  assert.equal((await call("GET", "/api/sessions")).status, 400, "project is required");
  assert.equal((await call("GET", "/api/sessions?project=nope")).status, 404);
});

// A deliverable's `ref` is a path on disk. `/file` serves the raw bytes (video needs Range to
// seek); `/view` wraps them in the smallest page that makes each kind readable.
test("a manual move into DOING wakes the card's session; any other move does not", async (t) => {
  const woke = [];
  const wake = async (_db, project, card) => { woke.push(`${project.slug}#${card.id}`); return null; };
  const { call } = await server(t, { wake });
  await call("POST", "/api/projects", { slug: "wk" });
  const card = (await call("POST", "/api/cards", { project: "wk", title: "run me" })).data.card;

  const doing = (await call("POST", `/api/cards/wk/${card.id}/move`, { columnId: "doing", version: card.version })).data.card;
  assert.equal(doing.columnId, "doing");
  assert.deepEqual(woke, [`wk#${card.id}`], "moving into DOING is a request to run the card");

  const done = (await call("POST", `/api/cards/wk/${card.id}/move`, { columnId: "done", version: doing.version })).data.card;
  assert.equal(done.columnId, "done");
  assert.equal(woke.length, 1, "moving on to DONE does not wake");
});

test("a wake that throws does not break the move that asked for it", async (t) => {
  const wake = async () => { throw new Error("no pi-web and no pi"); };
  const { call } = await server(t, { wake });
  await call("POST", "/api/projects", { slug: "boom" });
  const card = (await call("POST", "/api/cards", { project: "boom", title: "still moves" })).data.card;
  const moved = await call("POST", `/api/cards/boom/${card.id}/move`, { columnId: "doing", version: card.version });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.card.columnId, "doing", "the move landed even though the wake failed");
});

test("deliverable file: raw bytes, Range seek, and 404 for a missing, directory or `..` ref", async (t) => {
  const { call, getBytes } = await server(t);
  await call("POST", "/api/projects", { slug: "dv" });
  const dir = await mkdtemp(path.join(tmpdir(), "kb-ref-"));
  const clip = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const note = path.join(dir, "note.md");
  const video = path.join(dir, "clip.mp4");
  const bin = path.join(dir, "blob.bin");
  await writeFile(note, "# title\n- one\n");
  await writeFile(video, clip);
  await writeFile(bin, "raw");

  const dvCard = (await call("POST", "/api/cards", { project: "dv", title: "files" })).data.card;
  const add = async (title, ref) => (await call("POST", "/api/deliverables", { project: "dv", title, ref, cardId: dvCard.id })).data.deliverable;
  const d = await add("note", note);
  const v = await add("clip", video);
  const b = await add("bin", bin);

  const full = await getBytes(`/api/deliverables/dv/${d.id}/file`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  assert.equal(full.bytes.toString(), "# title\n- one\n");
  assert.equal((await getBytes(`/api/deliverables/dv/${b.id}/file`)).headers.get("content-type"), "application/octet-stream");

  const part = await getBytes(`/api/deliverables/dv/${v.id}/file`, { range: "bytes=2-5" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 2-5/${clip.length}`);
  assert.deepEqual(part.bytes, Buffer.from([2, 3, 4, 5]));
  const tail = await getBytes(`/api/deliverables/dv/${v.id}/file`, { range: "bytes=-3" });
  assert.equal(tail.status, 206);
  assert.deepEqual(tail.bytes, Buffer.from([7, 8, 9]));
  const past = await getBytes(`/api/deliverables/dv/${v.id}/file`, { range: "bytes=99-100" });
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("content-range"), `bytes */${clip.length}`);

  assert.equal((await getBytes("/api/deliverables/dv/999/file")).status, 404, "no such deliverable");
  assert.equal((await getBytes(`/api/deliverables/nope/${d.id}/file`)).status, 404, "no such project");
  const noRef = await add("no ref", "");
  assert.equal((await getBytes(`/api/deliverables/dv/${noRef.id}/file`)).status, 404, "no ref set");
  const gone = await add("gone", path.join(dir, "nope.md"));
  assert.equal((await getBytes(`/api/deliverables/dv/${gone.id}/file`)).status, 404, "ref does not exist");
  const asDir = await add("dir", dir);
  assert.equal((await getBytes(`/api/deliverables/dv/${asDir.id}/file`)).status, 404, "a directory is not a file");
  const trav = await add("trav", `${dir}/../../../../../../etc/passwd`);
  assert.equal((await getBytes(`/api/deliverables/dv/${trav.id}/file`)).status, 404, "`..` never resolves");
});

test("deliverable asset: a page resolves a sibling file name, same card first", async (t) => {
  const { call, getBytes } = await server(t);
  await call("POST", "/api/projects", { slug: "as" });
  await call("POST", "/api/projects", { slug: "as2" });
  const dir = await mkdtemp(path.join(tmpdir(), "kb-asset-"));
  const mine = (await call("POST", "/api/cards", { project: "as", title: "page" })).data.card;
  const other = (await call("POST", "/api/cards", { project: "as", title: "other" })).data.card;

  const add = async (project, ref, cardId) =>
    (await call("POST", "/api/deliverables", { project, title: path.basename(ref), ref, cardId })).data.deliverable;

  const pageFile = path.join(dir, "page.html");
  await writeFile(pageFile, '<img src="photo.png">');
  const page = await add("as", pageFile, mine.id);

  const near = path.join(dir, "photo.png");
  await writeFile(near, PNG);
  await add("as", near, mine.id);
  const farDir = await mkdtemp(path.join(tmpdir(), "kb-asset-far-"));
  const far = path.join(farDir, "photo.png");
  await writeFile(far, Buffer.from([9, 9, 9, 9]));
  // The far one has the higher id, so only the same-card rule can pick the near one.
  await add("as", far, other.id);

  const got = await getBytes(`/api/deliverables/as/${page.id}/photo.png`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), "image/png");
  assert.deepEqual(got.bytes, PNG, "the page's own card wins over the higher-id one");

  const part = await getBytes(`/api/deliverables/as/${page.id}/photo.png`, { range: "bytes=0-3" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-3/${PNG.length}`);

  assert.equal((await getBytes(`/api/deliverables/as/${page.id}/nope.png`)).status, 404, "unknown asset");
  assert.equal((await getBytes(`/api/deliverables/as/${page.id}/page.html`)).status, 404, "a page is never an asset");
  assert.equal((await getBytes(`/api/deliverables/as/${page.id}/..%2Fphoto.png`)).status, 404, "traversal");
  assert.equal((await getBytes(`/api/deliverables/as/${page.id}/%2E%2E`)).status, 404, "`..` alone");
  assert.equal((await getBytes(`/api/deliverables/as/999/photo.png`)).status, 404, "no such page");

  const alienDir = await mkdtemp(path.join(tmpdir(), "kb-asset-b-"));
  const alien = path.join(alienDir, "alien.png");
  await writeFile(alien, PNG);
  const alienCard = (await call("POST", "/api/cards", { project: "as2", title: "alien" })).data.card;
  await add("as2", alien, alienCard.id);
  assert.equal((await getBytes(`/api/deliverables/as/${page.id}/alien.png`)).status, 404, "another project is not visible");
});

test("deliverable view: md is rendered, html passes through, media gets its element", async (t) => {
  const { call, getText } = await server(t);
  await call("POST", "/api/projects", { slug: "vw" });
  const dir = await mkdtemp(path.join(tmpdir(), "kb-view-"));
  const vwCard = (await call("POST", "/api/cards", { project: "vw", title: "views" })).data.card;
  const add = async (title, ref) => (await call("POST", "/api/deliverables", { project: "vw", title, ref, cardId: vwCard.id })).data.deliverable;

  const mdFile = path.join(dir, "readme.md");
  await writeFile(mdFile, "# head\n**done** and `npm test`\n- one\n[ok](https://example.com)\n[bad](javascript:alert(1))\n<script>alert(2)</script>");
  const mdId = (await add("readme", mdFile)).id;
  const mdView = await getText(`/api/deliverables/vw/${mdId}/view`);
  assert.equal(mdView.status, 200);
  assert.equal(mdView.headers.get("content-type"), "text/html; charset=utf-8");
  assert.ok(mdView.text.includes('<meta charset="utf-8">'));
  assert.ok(mdView.text.includes("<strong>done</strong>"), mdView.text);
  assert.ok(mdView.text.includes("<code>npm test</code>"));
  assert.ok(mdView.text.includes("<ul><li>one</li></ul>"), mdView.text);
  assert.ok(mdView.text.includes('href="https://example.com"'));
  assert.equal(mdView.text.includes('href="javascript'), false, "javascript: links stay text");
  assert.equal(mdView.text.includes("<script>"), false, "the source html is escaped");

  const htmlFile = path.join(dir, "page.html");
  await writeFile(htmlFile, "<h1>hi</h1>");
  const htmlId = (await add("page", htmlFile)).id;
  const htmlView = await getText(`/api/deliverables/vw/${htmlId}/view`);
  assert.equal(htmlView.headers.get("content-type"), "text/html; charset=utf-8");
  assert.ok(htmlView.text.includes("<h1>hi</h1>"), "html is served as-is");

  const pngFile = path.join(dir, "pic.png");
  await writeFile(pngFile, PNG);
  const pngId = (await add("pic", pngFile)).id;
  const pngView = await getText(`/api/deliverables/vw/${pngId}/view`);
  assert.ok(pngView.text.includes(`<img class="media" src="/api/deliverables/vw/${pngId}/file"`), pngView.text);

  const mp4File = path.join(dir, "clip.mp4");
  await writeFile(mp4File, Buffer.from([0, 1, 2]));
  const mp4Id = (await add("clip", mp4File)).id;
  const mp4View = await getText(`/api/deliverables/vw/${mp4Id}/view`);
  assert.ok(mp4View.text.includes(`<video class="media" controls autoplay src="/api/deliverables/vw/${mp4Id}/file"`), mp4View.text);

  const pdfFile = path.join(dir, "doc.pdf");
  await writeFile(pdfFile, "%PDF-1.4");
  const pdfId = (await add("doc", pdfFile)).id;
  const pdfView = await getText(`/api/deliverables/vw/${pdfId}/view`);
  assert.ok(pdfView.text.includes(`<iframe src="/api/deliverables/vw/${pdfId}/file"`), pdfView.text);

  const binFile = path.join(dir, "blob.bin");
  await writeFile(binFile, "raw");
  const binId = (await add("blob", binFile)).id;
  const binView = await getText(`/api/deliverables/vw/${binId}/view`);
  assert.ok(binView.text.includes("blob.bin"), "the file name is shown");
  assert.ok(binView.text.includes(`href="/api/deliverables/vw/${binId}/file"`), binView.text);

  assert.equal((await getText(`/api/deliverables/vw/${binId}/view`)).text.includes("<script"), false, "no dashboard js");
  assert.equal((await getText("/api/deliverables/vw/999/view")).status, 404);
  assert.equal((await getText(`/api/deliverables/vw/${(await add("gone", path.join(dir, "x.md"))).id}/view`)).status, 404);
});

// Every door into DOING is a request to run the card, and exactly one wake per door: a second
// prompt for a card already running just refills pi-web's queue.
test("a wake fires for each door into DOING, and for no other write", async (t) => {
  const woke = [];
  const wake = async (_db, project, card) => { woke.push(`${project.slug}#${card.id}`); return null; };
  const { call } = await server(t, { wake });

  // 1. a card created straight into DOING
  await call("POST", "/api/projects", { slug: "door" });
  const born = (await call("POST", "/api/cards", { project: "door", title: "born doing", columnId: "doing" })).data.card;
  assert.deepEqual(woke, [`door#${born.id}`], "creating a card in DOING is the same request a drop is");

  // 2. a card created without a column stays in TODO: nothing to run
  await call("POST", "/api/cards", { project: "door", title: "just todo" });
  assert.equal(woke.length, 1, "a card nobody put in DOING is not run");

  // 3. the loop's own tick moved a card into DOING
  await call("POST", "/api/projects", { slug: "runner" });
  const ready = (await call("POST", "/api/cards", { project: "runner", title: "loop me" })).data.card;
  await call("POST", "/api/loop/start", { project: "runner" });
  const ticked = (await call("POST", "/api/loop/tick", { project: "runner" })).data;
  assert.equal(ticked.moved.id, ready.id, "the tick moved the ready card");
  assert.deepEqual(woke, [`door#${born.id}`, `runner#${ready.id}`], "a tick with no supervisor behind it still wakes what it moved");

  // 4. a move into the column the card is already in is a no-op, not a second run
  const same = await call("POST", `/api/cards/runner/${ready.id}/move`, { columnId: "doing", version: ticked.moved.version });
  assert.equal(same.status, 200);
  assert.equal(woke.length, 2, "re-dropping a card into its own column does not wake it again");

  // 5. a move anywhere else is not a run
  const done = await call("POST", `/api/cards/runner/${ready.id}/move`, { columnId: "done", version: same.data.card.version });
  assert.equal(done.data.card.columnId, "done");
  assert.equal(woke.length, 2, "moving out of DOING does not wake anything");
});

// #25: the loop route is the one place to ask "who does this process think it is running".
test("the loop route reports the wakes this process believes are running", async (t) => {
  const { call } = await server(t, { wake: async () => null });
  await call("POST", "/api/projects", { slug: "diag" });
  const card = (await call("POST", "/api/cards", { project: "diag", title: "who runs" })).data.card;
  await call("POST", `/api/cards/diag/${card.id}/move`, { columnId: "doing", version: card.version });

  const loop = (await call("GET", "/api/loop?project=diag")).data.loop;
  assert.ok(Array.isArray(loop.running), "the response names the running wakes, even when there are none");
  for (const e of loop.running) {
    assert.equal(typeof e.projectId, "string");
    assert.equal(typeof e.cardId, "number");
    assert.equal(typeof e.startedAt, "number");
  }
  // The wake here is a spy, so no child was spawned and nothing is running. Format is what is
  // asserted above; the entries themselves are covered by tests/unit/agent-driver.test.mjs.
  assert.deepEqual(loop.running.filter((e) => e.projectId === "diag"), []);
});

test("cards: handover round-trips through create and patch", async (t) => {
  const { call } = await server(t);
  await call("POST", "/api/projects", { slug: "ho" });
  const c = await call("POST", "/api/cards", { project: "ho", columnId: "todo", title: "t", handover: "  first  " });
  assert.equal(c.status, 201);
  assert.equal(c.data.card.handover, "first");
  const p = await call("PATCH", `/api/cards/ho/${c.data.card.id}`, { handover: "second", version: c.data.card.version });
  assert.equal(p.status, 200);
  assert.equal(p.data.card.handover, "second");
  const cards = (await call("GET", "/api/cards?project=ho")).data.cards;
  assert.equal(cards.find((x) => x.id === c.data.card.id).handover, "second");
  const bad = await call("PATCH", `/api/cards/ho/${c.data.card.id}`, { handover: 123, version: p.data.card.version });
  assert.equal(bad.status, 422);
});
