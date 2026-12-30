// W3F: the v2 sgent sdspter (extensions/ksnban-v2.ts + src/agent/adapter.ts).
// Temp home only — ~/.pi/kanban is never touched.
import "./_ts-hooks.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const { executeInit, planInit } = await import("../../src/persistence/init.ts");

const root = await mkdtemp(path.join(tmpdir(), "kb-adapter-"));
const home = path.join(root, ".pi", "kanban");
await executeInit(planInit(new Date(), home), { confirmed: true });
process.env.KANBAN_HOME = home;
// A real free port: the server now runs as its own process, so a KANBAN_PORT of 0 would make
// the URL we poll (`:0`) unreachable. Same dance as tests/kanban-auto-tick.test.mjs.
process.env.KANBAN_PORT = String(
  await new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  }),
);

const A = await import("../../src/agent/adapter.ts");
const R = await import("../../src/persistence/repos.ts");

// A cwd that is not a git repo: the project is its own basename.
const cwd = path.join(root, "demo-repo");
await mkdtemp(cwd + "-"); // creates tmp dir only; make the real one below
await (await import("node:fs/promises")).mkdir(cwd, { recursive: true });
const env = { cwd, actor: "test" };
const slug = A.projectSlugOf(cwd);
// A real 1x1 PNG: the media store sniffs magic bytes, so a fake extension is not enough.
const pngPathForTest = path.join(root, "assets", "deliverable.png");
await (await import("node:fs/promises")).mkdir(path.join(root, "assets"), { recursive: true });
await (await import("node:fs/promises")).writeFile(pngPathForTest, Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"));

after(async () => {
  await A.closeRuntime();
  await rm(root, { recursive: true, force: true });
});

test("slug: a directory name normalizes, an empty one falls back", () => {
  assert.equal(A.normalizeSlug("My App/Ünïcode!"), "my-app-u-ni-code");
  assert.equal(A.normalizeSlug("__"), ""); // an unusable name normalizes to nothing...
  assert.equal(A.projectSlugOf(path.join(root, "__")), "inbox"); // ...and the board falls back
  assert.equal(A.projectSlugOf(cwd), "demo-repo");
});

test("kanban add: a leading #token is body text, never a board (#158 trap)", async () => {
  // A body that starts with an issue number was read as v1's #slug and put the card on a
  // phantom board named 158 (its card id 1). The board comes from project / the cwd instead,
  // so the token stays in the title. project: "trap" keeps the cwd board's ids for the next test.
  const first = "#158 の修正で頭を食わない";
  const add = await A.executeKanban({ action: "add", project: "trap", text: first }, env);
  assert.equal(add.ok, true, add.text);
  const card = add.details.cards.find((c) => c.title === first);
  assert.ok(card, add.text);
  assert.equal(card.projectId, "trap");
  // !N and due: cannot start a sentence, so they still parse; the token run ends at #.
  const second = await A.executeKanban({ action: "add", project: "trap", text: "!3 due:2026-03-04 #158 二枚目" }, env);
  assert.equal(second.ok, true, second.text);
  const c2 = second.details.cards.find((c) => c.title === "#158 二枚目");
  assert.ok(c2, second.text);
  assert.equal(c2.estimate, 3);
  assert.equal(c2.due, "2026-03-04");
  assert.equal(c2.projectId, "trap");
  const global = await A.executeKanban({ action: "list", scope: "global" }, env);
  assert.doesNotMatch(global.text, /^158:/m, "phantom board 158 was created");
});

test("kanban: a first write creates the board, add -> list -> move -> edit", async () => {
  const add = await A.executeKanban({ action: "add", text: "first card" }, env);
  assert.equal(add.ok, true, add.text);
  assert.match(add.text, /added #1/);
  assert.equal(add.details.nextId, 2);

  const list = await A.executeKanban({ action: "list" }, env);
  assert.match(list.text, new RegExp(`\\[project ${slug}\\]`));
  assert.match(list.text, /#1 first card/);

  assert.equal((await A.executeKanban({ action: "move", id: 1, col: "doing" }, env)).ok, true);
  assert.match((await A.executeKanban({ action: "list" }, env)).text, /DOING #1 first card/);

  const edit = await A.executeKanban(
    { action: "edit", id: 1, text: "renamed", priority: 5, labels: "a, b", blocked: "waiting", session: "s-1", commit: "ABC1234" },
    env,
  );
  assert.equal(edit.ok, true, edit.text);
  const card = edit.details.cards.find((c) => c.id === 1);
  assert.equal(card.title, "renamed");
  assert.equal(card.priority, 5);
  assert.deepEqual(card.labels, ["a", "b"]);
  assert.equal(card.blockedReason, "waiting");
  assert.equal(card.sessionId, "s-1");
  assert.equal(card.commit, "abc1234");

  // blocked:false clears it
  const unblocked = await A.executeKanban({ action: "edit", id: 1, blocked: false }, env);
  assert.equal(unblocked.details.cards.find((c) => c.id === 1).blockedReason, null);
});

test("kanban: a card added from a pi session links to it, and an edit leaves it alone", async () => {
  const linked = { ...env, sessionId: "0a1b2c3d-0000-4000-8000-000000000000" };
  const added = await A.executeKanban({ action: "add", text: "wake me from here" }, linked);
  assert.equal(added.ok, true, added.text);
  const id = added.details.nextId - 1;
  assert.equal(added.details.cards.find((c) => c.id === id).sessionId, linked.sessionId, "env session id names the card's session");

  // The cwd alone carries no session: an add there stays unlinked.
  const plain = await A.executeKanban({ action: "add", text: "no session here" }, env);
  assert.equal(plain.details.cards.find((c) => c.id === plain.details.nextId - 1).sessionId, null);

  // edit without `session` must not overwrite the id the card already has.
  const edited = await A.executeKanban({ action: "edit", id, text: "renamed again" }, linked);
  assert.equal(edited.details.cards.find((c) => c.id === id).sessionId, linked.sessionId);
  const relinked = await A.executeKanban({ action: "edit", id, session: "s-explicit" }, linked);
  assert.equal(relinked.details.cards.find((c) => c.id === id).sessionId, "s-explicit");
});

test("kanban: a long text keeps everything (head -> title, whole text -> body)", async () => {
  const long = `${"x".repeat(600)} tail`;
  const out = await A.executeKanban({ action: "add", text: long }, env);
  const card = out.details.cards.find((c) => c.id === out.details.nextId - 1);
  assert.equal(card.title.length, 500);
  assert.equal(card.body, long);
});

test("kanban: nextFireAt becomes the due DATE; +1d is tomorrow", async () => {
  const out = await A.executeKanban({ action: "add", text: "scheduled", nextFireAt: "+1d" }, env);
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const card = out.details.cards.find((c) => c.text?.includes("scheduled") || c.title === "scheduled");
  assert.equal(card.due, tomorrow);
  await assert.rejects(
    () => A.executeKanban({ action: "add", text: "bad date", nextFireAt: "not a date" }, env),
    /nextFireAt/,
  );
});

test("kanban: project=<slug> never falls back to a leading match", async () => {
  const other = await A.executeKanban({ action: "add", project: "alpha-proj", text: "in alpha" }, env);
  assert.equal(other.ok, true, other.text);
  // "alpha" is not a board: a prefix of "alpha-proj" must NOT be matched, and a read names
  // the (empty) board it resolved to instead of silently listing another project's cards.
  const list = await A.executeKanban({ action: "list", project: "alpha" }, env);
  assert.match(list.text, /\[project alpha\]/);
  assert.doesNotMatch(list.text, /in alpha/);
  // an explicit slug keeps the default board untouched
  assert.match((await A.executeKanban({ action: "list" }, env)).text, new RegExp(`\\[project ${slug}\\]`));

  const written = await A.executeKanban({ action: "add", project: "alpha", text: "own board" }, env);
  assert.equal(written.ok, true);
  assert.match((await A.executeKanban({ action: "list", project: "alpha-proj" }, env)).text, /in alpha/);
});

test("kanban: global is a read-only aggregate", async () => {
  const g = await A.executeKanban({ action: "list", scope: "global" }, env);
  assert.equal(g.ok, true);
  assert.match(g.text, /\[global\]/);
  assert.match(g.text, /alpha-proj\/#1 in alpha/);

  const refused = await A.executeKanban({ action: "add", scope: "global", text: "nope" }, { cwd, actor: "test" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /read-only/);
  const removed = await A.executeKanban({ action: "remove", scope: "global", id: 1 }, env);
  assert.equal(removed.ok, false);
  // the card is still there - a refusal must not be a soft delete
  assert.match((await A.executeKanban({ action: "list", scope: "global" }, env)).text, /alpha-proj\/#1/);
});

test("kanban: ids are per board, so a missing id fails loudly instead of hitting another board", async () => {
  await assert.rejects(
    () => A.executeKanban({ action: "move", id: 9999, col: "done" }, env),
    (err) => /9999/.test(err.message),
  );
  assert.equal((await A.executeKanban({ action: "move", id: 1 }, env)).ok, false); // col omitted
  assert.equal((await A.executeKanban({ action: "add", text: "  " }, env)).ok, false);
  assert.equal((await A.executeKanban({ action: "edit", id: 1 }, env)).ok, false);
});

test("kanban: img stores a real image and attaches it, ref records the path", async () => {
  // The upload path sniffs magic bytes, so the fixture has to be a real PNG.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64");
  const { writeFile, mkdir } = await import("node:fs/promises");
  await mkdir(path.join(root, "assets"), { recursive: true });
  const pngPath = path.join(root, "assets", "shot.png");
  await writeFile(pngPath, png);
  const txtPath = path.join(root, "assets", "notes.txt");
  await writeFile(txtPath, "not an image");
  const htmlPath = path.join(root, "assets", "page.html");
  await writeFile(htmlPath, "<script>alert(1)</script>");

  const missing = await A.executeKanban({ action: "img", id: 1, image: "/tmp/nope.png" }, env);
  assert.equal(missing.ok, false);
  assert.match(missing.text, /cannot read/);

  // Text passes; a page that would run as our own origin does not.
  const text = await A.executeKanban({ action: "img", id: 1, image: txtPath }, env);
  assert.equal(text.ok, true, text.text);
  assert.match(text.text, /text\/plain/);
  const notAllowed = await A.executeKanban({ action: "img", id: 1, image: htmlPath }, env);
  assert.equal(notAllowed.ok, false);
  assert.match(notAllowed.text, /not an image, pdf, media, zip or plain-text file/);

  const ok = await A.executeKanban({ action: "img", id: 1, image: pngPath }, env);
  assert.equal(ok.ok, true, ok.text);
  assert.match(ok.text, /attached #\d+ to card #1 \(image\/png/);

  const ref = await A.executeKanban({ action: "ref", id: 1, image: "/tmp/report.html" }, env);
  assert.equal(ref.ok, true, ref.text);
  assert.match(ref.text, /referenced \/tmp\/report\.html on card #1/);
  assert.equal(ref.details.cards.find((c) => c.id === 1).ref, "/tmp/report.html");

  // A relative path is resolved against the cwd, not the process cwd.
  const relative = await A.executeKanban({ action: "img", id: 1, image: path.relative(env.cwd, pngPath) }, env);
  assert.equal(relative.ok, true, relative.text);
});

test("kanban: resume starts the doing-loop; check self-tests; url carries the token", async () => {
  const resume = await A.executeKanban({ action: "resume" }, env);
  assert.equal(resume.ok, true, resume.text);
  assert.match(resume.text, new RegExp(`loop running for ${slug}`));

  const check = await A.executeKanban({ action: "check" }, env);
  assert.equal(check.ok, true, check.text);
  const report = JSON.parse(check.text);
  assert.equal(report.db.ok, true);
  assert.ok(report.schemaVersion >= 2);
  assert.ok(report.counts.cards >= 1);

  const url = await A.executeKanban({ action: "url" }, env);
  assert.equal(url.ok, true, url.text);
  assert.match(url.text, /^http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]+$/);
  assert.equal(url.details.url, url.text);
});

test("deliverable: its own id space, and the card space is untouched", async () => {
  const noCard = await A.executeDeliverable({ action: "add", text: "no-card.png", ref: pngPathForTest }, env);
  assert.equal(noCard.ok, false, "cardId なしの add が通ってしまう");
  assert.match(noCard.text, /cardId/);
  const add = await A.executeDeliverable({ action: "add", text: "shot.png", ref: pngPathForTest, cardId: 1 }, env);
  assert.equal(add.ok, true, add.text);
  assert.match(add.text, /added deliverable #1/); // card #1 exists on this board too

  const list = await A.executeDeliverable({ action: "list" }, env);
  assert.match(list.text, /#1 shot\.png/);
  assert.match(list.text, new RegExp(`ref:${pngPathForTest.replaceAll("/", "\\/")}`));

  const ref = await A.executeDeliverable({ action: "ref", id: 1, ref: pngPathForTest }, env);
  assert.equal(ref.ok, true, ref);
  assert.match(ref.text, /deliverable\.png/);

  assert.equal((await A.executeDeliverable({ action: "edit", id: 1, text: "shot v2" }, env)).ok, true);
  assert.match((await A.executeDeliverable({ action: "list" }, env)).text, /shot v2/);

  const img = await A.executeDeliverable({ action: "img", id: 1, image: pngPathForTest }, env);
  assert.equal(img.ok, true, img.text);
  assert.match(img.text, /attached image #\d+ to deliverable #1/);
  assert.equal((await A.executeDeliverable({ action: "img", id: 99, image: pngPathForTest }, env)).ok, false);

  assert.equal((await A.executeDeliverable({ action: "remove", id: 1 }, env)).ok, true);
  assert.match((await A.executeDeliverable({ action: "list" }, env)).text, /no deliverables/);

  const global = await A.executeDeliverable({ action: "list", scope: "global" }, env);
  assert.equal(global.ok, true);
  assert.match(global.text, /no deliverables|\[global\]/);
  assert.equal((await A.executeDeliverable({ action: "add", scope: "global", text: "x" }, env)).ok, false);});

test("deliverable ref: a relative path lands in the db absolute, a missing file is refused on the spot, and a directory is not a file", async () => {
  // #27: nous passed cwd-relative refs; the server read them against the kanban home and 404'd.
  // `..` included on purpose: resolve normalizes it, so the stored path stays absolute and clean.
  const add = await A.executeDeliverable({ action: "add", text: "chat flow", ref: "../assets/deliverable.png", cardId: 1 }, env);
  assert.equal(add.ok, true, add.text);
  const stored = (await A.executeDeliverable({ action: "list" }, env)).details.deliverables?.find((d) => d.title === "chat flow");
  assert.equal(stored?.ref, pngPathForTest);

  // a ref-less add is legitimate (text-only deliverable): the empty branch must stay ok
  const bare = await A.executeDeliverable({ action: "add", text: "note only", cardId: 1 }, env);
  assert.equal(bare.ok, true, bare.text);
  const bareRow = bare.details.deliverables?.find((d) => d.title === "note only");
  assert.ok(bareRow, "the ref-less add must have landed");
  assert.ok(!bareRow.ref, "an empty ref must store empty, not be rejected");
  assert.equal((await A.executeDeliverable({ action: "remove", id: bareRow.id }, env)).ok, true);

  const missing = await A.executeDeliverable({ action: "add", text: "ghost", ref: "assets/no-such.png", cardId: 1 }, env);
  assert.equal(missing.ok, false);
  assert.match(missing.text, /ref is not an existing file/);

  // existsSync alone would pass a directory — the server's statSync().isFile() would 404 later
  const before = (await A.executeDeliverable({ action: "list" }, env)).details.deliverables?.length ?? 0;
  const dir = await A.executeDeliverable({ action: "add", text: "dir", ref: ".", cardId: 1 }, env);
  assert.equal(dir.ok, false);
  assert.match(dir.text, /ref is not an existing file/);
  const after = (await A.executeDeliverable({ action: "list" }, env)).details.deliverables?.length ?? 0;
  assert.equal(after, before, "a refused add must not leave a row behind");

  const repoint = await A.executeDeliverable({ action: "ref", id: stored.id, ref: "assets/no-such.png" }, env);
  assert.equal(repoint.ok, false);
  assert.match(repoint.text, /ref is not an existing file/);

  assert.equal((await A.executeDeliverable({ action: "remove", id: stored.id }, env)).ok, true);
});

test("deliverable edit: cardId reparent/clear, verdict/comment set and clear, missing card refused", async () => {
  // #86: a deliverable edit can move the link, set its own verdict/comment, and clear each.
  const p = "deliv-edit";
  const c1 = await A.executeKanban({ action: "add", project: p, text: "card one" }, env);
  const c2 = await A.executeKanban({ action: "add", project: p, text: "card two" }, env);
  const id1 = c1.details.cards.find((c) => c.title === "card one").id;
  const id2 = c2.details.cards.find((c) => c.title === "card two").id;

  const added = await A.executeDeliverable({
    action: "add", project: p, text: "with meta", cardId: id1, verdict: "pass", comment: "first memo",
  }, env);
  assert.equal(added.ok, true, added.text);
  let d = added.details.deliverables.find((x) => x.title === "with meta");
  assert.ok(d, "add の成果物が一覧に無い");
  assert.equal(d.cardId, id1, "add の cardId が保存されない");
  assert.equal(d.meta?.verdict, "pass", "add の verdict が meta.verdict に入らない");
  assert.equal(d.meta?.comment, "first memo", "add の comment が meta.comment に入らない");

  const badAdd = await A.executeDeliverable({ action: "add", project: p, text: "ghost", cardId: 9999 }, env);
  assert.equal(badAdd.ok, false, "存在しないカードへの add が通ってしまう");
  assert.match(badAdd.text, /card/);

  const reparent = await A.executeDeliverable({ action: "edit", project: p, id: d.id, cardId: id2 }, env);
  assert.equal(reparent.ok, true, reparent.text);
  d = (await A.executeDeliverable({ action: "list", project: p }, env)).details.deliverables.find((x) => x.id === d.id);
  assert.equal(d.cardId, id2, "edit で紐付けが付け替わらない");
  assert.equal(d.meta?.verdict, undefined, "紐付け変更で移動先カードの判定リセットに伴い meta.verdict も消える");
  assert.equal(d.meta?.comment, "first memo", "紐付け変更で meta.comment が消えた");

  const missing = await A.executeDeliverable({ action: "edit", project: p, id: d.id, cardId: 9999 }, env);
  assert.equal(missing.ok, false, "存在しないカードへの付け替えが通ってしまう");
  assert.match(missing.text, /card/);
  d = (await A.executeDeliverable({ action: "list", project: p }, env)).details.deliverables.find((x) => x.id === d.id);
  assert.equal(d.cardId, id2, "拒否した edit が紐付けを変えた");

  const cleared = await A.executeDeliverable({ action: "edit", project: p, id: d.id, cardId: 0 }, env);
  assert.equal(cleared.ok, false, "cardId=0 の解除が通ってしまう");
  assert.match(cleared.text, /cardId/);
  d = (await A.executeDeliverable({ action: "list", project: p }, env)).details.deliverables.find((x) => x.id === d.id);
  assert.equal(d.cardId, id2, "拒否した edit が紐付けを変えた");

  const vclear = await A.executeDeliverable({ action: "edit", project: p, id: d.id, verdict: "" }, env);
  assert.equal(vclear.ok, true, vclear.text);
  d = (await A.executeDeliverable({ action: "list", project: p }, env)).details.deliverables.find((x) => x.id === d.id);
  assert.equal(d.meta?.verdict, undefined, "空 verdict で meta.verdict が消えない");
  assert.equal(d.meta?.comment, "first memo", "verdict だけの edit で comment が消えた");

  const ccheck = await A.executeDeliverable({ action: "edit", project: p, id: d.id, comment: "second" }, env);
  assert.equal(ccheck.ok, true, ccheck.text);
  d = (await A.executeDeliverable({ action: "list", project: p }, env)).details.deliverables.find((x) => x.id === d.id);
  assert.equal(d.meta?.comment, "second", "comment の更新が入らない");

  const cclear = await A.executeDeliverable({ action: "edit", project: p, id: d.id, comment: "" }, env);
  assert.equal(cclear.ok, true, cclear.text);
  d = (await A.executeDeliverable({ action: "list", project: p }, env)).details.deliverables.find((x) => x.id === d.id);
  assert.equal(d.meta?.comment, undefined, "空 comment で meta.comment が消えない");

  const invalid = await A.executeDeliverable({ action: "edit", project: p, id: d.id, verdict: "hold" }, env);
  assert.equal(invalid.ok, false, "未知の verdict が通ってしまう");
  assert.match(invalid.text, /verdict/);
});

test("#87 deliverable add/edit clears the linked card verdict", async () => {
  const p = "verdict-reset";
  const addCard = async (title, labels) => {
    const out = await A.executeKanban({ action: "add", project: p, text: title, labels }, env);
    assert.equal(out.ok, true, out.text);
    return out.details.cards.find((c) => c.title === title);
  };
  const labelsOf = async (id) => {
    const out = await A.executeKanban({ action: "list", project: p }, env);
    return out.details.cards.find((c) => c.id === id).labels;
  };
  const rt = await A.kanbanRuntime();
  assert.ok(rt.db, "v2 db expected");
  const cardUpdates = (id) => R.listTimeline(rt.db, p, { limit: 1000 })
    .filter((e) => e.entityType === "card" && e.kind === "card.updated" && e.entityId.endsWith("#" + id));

  // Verdict labels are bare values (pass/retake/final/abort), alongside unrelated labels.
  const passCard = await addCard("pass card", "review:qa, pass");
  assert.equal(passCard.labels.includes("pass"), true);
  const added = await A.executeDeliverable({
    action: "add", project: p, text: "proof-pass", cardId: passCard.id, verdict: "pass",
  }, env);
  assert.equal(added.ok, true, added.text);
  assert.deepEqual(await labelsOf(passCard.id), ["review:qa", "pass"], "adding a deliverable with a verdict clears then adopts that verdict");
  const passEvents = cardUpdates(passCard.id);
  assert.equal(passEvents.length, 2, "card verdict reset + adopted verdict append card.updated events");
  assert.deepEqual(passEvents[0].payload.patches, ["labels"], "event records the labels patch");
  const passDeliv = added.details.deliverables.find((d) => d.title === "proof-pass");
  assert.equal(passDeliv.meta?.verdict, "pass", "the deliverable's own verdict stays independent");

  const finalCard = await addCard("final card", "review:qa, final");
  const addedFinal = await A.executeDeliverable({ action: "add", project: p, text: "proof-final", cardId: finalCard.id }, env);
  assert.equal(addedFinal.ok, true, addedFinal.text);
  assert.deepEqual(await labelsOf(finalCard.id), ["review:qa"], "final is also cleared");

  const plainCard = await addCard("no verdict", "review:qa");
  const before = cardUpdates(plainCard.id).length;
  const addedPlain = await A.executeDeliverable({ action: "add", project: p, text: "proof-plain", cardId: plainCard.id }, env);
  assert.equal(addedPlain.ok, true, addedPlain.text);
  assert.deepEqual(await labelsOf(plainCard.id), ["review:qa"], "labels stay untouched when there is no verdict");
  assert.equal(cardUpdates(plainCard.id).length, before, "no card.updated event when there is no verdict to clear");

  const src = await addCard("source", "pass");
  const dst = await addCard("destination", "final");
  const holder = await addCard("holder", "");
  const loose = await A.executeDeliverable({ action: "add", project: p, text: "loose", cardId: holder.id }, env);
  assert.equal(loose.ok, true, loose.text);
  const looseId = loose.details.deliverables.find((d) => d.title === "loose").id;
  const toDst = await A.executeDeliverable({ action: "edit", project: p, id: looseId, cardId: dst.id }, env);
  assert.equal(toDst.ok, true, toDst.text);
  assert.deepEqual(await labelsOf(dst.id), [], "reparent clears the destination card verdict");
  assert.deepEqual(await labelsOf(src.id), ["pass"], "reparent leaves the source card verdict alone");

  const restored = await A.executeKanban({ action: "edit", project: p, id: dst.id, labels: "review:qa, pass" }, env);
  assert.equal(restored.ok, true, restored.text);
  const beforeClear = cardUpdates(dst.id).length;
  const cleared = await A.executeDeliverable({ action: "edit", project: p, id: looseId, cardId: 0 }, env);
  assert.equal(cleared.ok, false, "cardId=0 の解除が通ってしまう");
  assert.deepEqual(await labelsOf(dst.id), ["review:qa", "pass"], "refused detach leaves the verdict alone");
  assert.equal(cardUpdates(dst.id).length, beforeClear, "refused detach appends no card.updated event");
});

test("injection: bounded, board-scoped, and it never carries the token", async () => {
  const text = await A.refreshInjection(cwd);
  assert.ok(text !== null);
  assert.match(text, new RegExp(`<kanban project="${slug}">`));
  assert.match(text, /TODO \d+ \/ DOING \d+ \/ DONE \d+/);
  assert.ok(text.trimEnd().endsWith("</kanban>"), "the block closes its tag");
  assert.match(text, /\(token link: \/kanban url\)/);
  assert.match(text, /^WORK: track your work as cards/m);
  const token = (await A.executeKanban({ action: "url" }, env)).text.split("token=")[1];
  assert.ok(!text.includes(token), "the token must not enter the prompt");
  assert.ok(text.length <= 2000);

  // first turn carries the full block; later turns keep only the counts and the live columns
  const short = await A.refreshInjection(cwd, false);
  assert.ok(short !== null);
  assert.match(short, new RegExp(`<kanban project="${slug}">`));
  assert.ok(!short.includes("WORK:"), "no static instruction line after the first turn");
  assert.ok(!short.includes("GUI:"), "no GUI line after the first turn");
  assert.ok(!short.includes("DONE 最新"), "no done listing after the first turn");
  assert.ok(!short.includes("(none)"), "an empty column is omitted, the header count says it");

  // an empty board injects nothing (no header-only noise in every prompt)
  assert.equal(await A.refreshInjection(path.join(root, "empty-project")), null);
});

test("injection: the done column shows the newest, not the highest priority", async () => {
  const columns = [
    { projectId: slug, id: "todo", name: "Todo", kind: "todo", ord: 0, wipLimit: null },
    { projectId: slug, id: "done", name: "Done", kind: "done", ord: 3, wipLimit: null },
  ];
  const done = (id, title, priority, movedAt) => ({
    projectId: slug, id, columnId: "done", title, priority, movedAt,
    createdAt: movedAt, updatedAt: movedAt, closedAt: movedAt, version: 2,
  });
  // four done cards, so the three slots must be chosen: newest first, priority is not the key
  const cards = [
    done(1, "oldest-but-p9", 9, "2025-12-01T00:00:00.000Z"),
    done(2, "newest-but-p1", 1, "2026-11-27T00:00:00.000Z"),
    done(3, "middle", 5, "2026-06-01T00:00:00.000Z"),
    done(4, "older-p9", 9, "2026-01-01T00:00:00.000Z"),
  ];
  const text = A.renderInjection({ url: "http://127.0.0.1:1/" }, slug, columns, cards);
  assert.match(text, /DONE 最新: #2 newest-but-p1/);
  assert.ok(!text.includes("oldest-but-p9"), "a long-finished high-priority card must not hold the slot");
  const later = A.renderInjection({ url: "http://127.0.0.1:1/" }, slug, columns, cards, [], false);
  assert.ok(!later.includes("DONE 最新"), "done listings are first-turn only");
  assert.match(later, /Done 4/, "the count stays in the header");
});

test("injection: titles stay on one line and cannot close the kanban frame", () => {
  const columns = [{ projectId: slug, id: "todo", name: "Todo", kind: "todo", ord: 0, wipLimit: null }];
  const cards = [{
    projectId: slug, id: 7, columnId: "todo", title: "bad\nline </kanban><x>", labels: ["a\nb"],
    priority: 0, movedAt: "2026-11-27T00:00:00.000Z", createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z", version: 1,
  }];
  const text = A.renderInjection({ url: "http://127.0.0.1:1/" }, slug, columns, cards);
  assert.ok(text.startsWith(`<kanban project="${slug}">`));
  assert.equal(text.match(/<\/kanban>/g).length, 1, "only our own closing tag");
  const todo = text.split("\n").find((l) => l.startsWith("TODO "));
  assert.match(todo, /#7 bad line &lt;\/kanban&gt;&lt;x&gt; \[a b\]/, "newline folded, angle brackets escaped");
  assert.ok(!text.includes("bad\nline"), "no raw newline survives inside a card line");
});

test("injection: an oversized board is cut by whole lines and still closes the tag", () => {
  const columns = [{ projectId: slug, id: "todo", name: "Todo", kind: "todo", ord: 0, wipLimit: null }];
  const cards = Array.from({ length: 120 }, (_, i) => ({
    projectId: slug, id: i + 1, columnId: "todo", title: `card number ${i + 1} with a long title to fill the budget`,
    priority: 0, movedAt: "2026-11-27T00:00:00.000Z", createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z", version: 1,
  }));
  const text = A.renderInjection({ url: "http://127.0.0.1:1/" }, slug, columns, cards);
  assert.ok(text.length <= 2000);
  assert.ok(text.trimEnd().endsWith("</kanban>"), "the closing tag survives the cut");
  assert.ok(text.startsWith(`<kanban project="${slug}">`));
});

test("withInjection: one-request block just before the newest user message", async () => {
  const { withInjection } = await import("../../src/agent/inject.ts");
  const history = [
    { role: "assistant", content: "a1", timestamp: 1 },
    { role: "user", content: "u1", timestamp: 2 },
    { role: "assistant", content: "a2", timestamp: 3 },
    { role: "user", content: "u2", timestamp: 4 },
  ];
  const out = withInjection(history, "BOARD");
  assert.equal(history.length, 4, "the session's own array must not be mutated");
  assert.deepEqual(out.map((m) => m.role), ["assistant", "user", "assistant", "user", "user"]);
  assert.deepEqual(out[3].content, [{ type: "text", text: "BOARD" }], "the block sits before the newest user turn");
  assert.equal(out[4].content, "u2", "the user's own message stays last");
  assert.equal(history.find((m) => m.content === "BOARD"), undefined, "nothing is added to the history");

  // an empty injection changes nothing at all
  assert.equal(withInjection(history, ""), history);

  // a request with no user message at all (a continued tool loop) gets it at the end
  const noUser = [{ role: "assistant", content: "a" }, { role: "toolResult", content: "r" }];
  assert.deepEqual(withInjection(noUser, "BOARD").at(-1).content, [{ type: "text", text: "BOARD" }]);
});

test("a home that does not exist yet is initialized on first use", async () => {
  const fresh = path.join(root, "fresh", ".pi", "kanban");
  const previous = process.env.KANBAN_HOME;
  await A.closeRuntime();
  process.env.KANBAN_HOME = fresh;
  try {
    const added = await A.executeKanban({ action: "add", text: "x" }, env);
    assert.equal(added.ok, true, "no init ceremony: the write just works on a new machine");
    assert.equal((await stat(path.join(fresh, "state.sqlite"))).isFile(), true);
    const check = await A.executeKanban({ action: "check" }, env);
    assert.equal(JSON.parse(check.text).db.ok, true);
  } finally {
    process.env.KANBAN_HOME = previous;
    await A.closeRuntime();
  }
});

test("extension: tools register `kanban` then `deliverable`, plus the /kanban command", async () => {
  process.env.KANBAN_HOME = home; // the extension warms a runtime on load
  const ext = (await import("../../extensions/kanban-v2.ts")).default;
  const tools = [];
  const commands = [];
  const events = new Map();
  ext({
    registerTool: (t) => tools.push(t),
    registerCommand: (name, def) => commands.push([name, def]),
    on: (name, cb) => events.set(name, cb),
  });
  assert.deepEqual(tools.map((t) => t.name), ["kanban", "deliverable"]);
  assert.deepEqual(commands.map(([name]) => name), ["kanban"]);
  assert.ok(events.has("before_agent_start"));

  // the v1 parameter surface survives
  const kanbanProps = Object.keys(tools[0].parameters.properties).sort();
  assert.deepEqual(kanbanProps, ["action", "blocked", "col", "commit", "handover", "id", "image", "labels", "nextFireAt", "priority", "project", "scope", "session", "text"]);
  const delivProps = Object.keys(tools[1].parameters.properties).sort();
  assert.deepEqual(delivProps, ["action", "archived", "cardId", "comment", "id", "image", "limit", "project", "ref", "scope", "text", "title", "verdict"]);

  // the schema's action/scope/col values must be the ones src/agent/compat.ts declares
  const compat = await import("../../src/agent/compat.ts");
  const constsOf = (schema) => schema.anyOf.map((t) => t.const).sort();
  assert.deepEqual(constsOf(tools[0].parameters.properties.action), [...compat.KANBAN_ACTIONS].sort());
  assert.deepEqual(constsOf(tools[1].parameters.properties.action), [...compat.DELIVERABLE_ACTIONS].sort());
  assert.deepEqual(constsOf(tools[0].parameters.properties.scope), [...compat.SCOPES].sort());
  assert.deepEqual(constsOf(tools[0].parameters.properties.col), [...compat.COLS].sort());
  assert.ok(constsOf(tools[1].parameters.properties.verdict).includes("spin"), "verdict schema accepts spin");

  // /kanban on a v1-only subcommand must answer, not create a card named "take"
  const notices = [];
  await commands[0][1].handler("take", { ui: { notify: (t) => notices.push(t) }, sessionManager: { getCwd: () => cwd } });
  assert.match(notices[0], /未実装/);

  // the tool call path works end to end through the extension's own execute
  const res = await tools[0].execute("call-1", { action: "add", text: "from the extension" }, null, null, {});
  assert.equal(res.isError, undefined, res.content[0].text);
  assert.match(res.content[0].text, /added #\d+/);

  // per-turn board: before_agent_start only fills the pending block, context_with_system
  // splices it in front of the newest user message for that ONE request (nous's shape), so
  // the session never stores the snapshot and the system prompt is untouched
  const ctx = { sessionManager: { getCwd: () => cwd, getSessionId: () => "s-inject" } };
  assert.equal(await events.get("before_agent_start")({ messageType: "assistant" }, ctx), undefined);
  assert.equal(events.get("context_with_system")({ messages: [{ role: "user", content: "hi" }] }, ctx), undefined,
    "a turn started by a custom message injects nothing");

  assert.equal(await events.get("before_agent_start")({ messageType: "user" }, ctx), undefined,
    "the block travels through context_with_system, not a session message");
  const history = [{ role: "user", content: "hi", timestamp: 1 }];
  const spliced = events.get("context_with_system")({ messages: history }, ctx);
  assert.equal(history.length, 1, "the request array itself is left alone");
  assert.equal(spliced.messages.length, 2);
  assert.match(spliced.messages[0].content[0].text, /<kanban project="/);
  assert.equal(spliced.messages[1].content, "hi");

  // an empty board for the calling cwd means no block at all
  const otherCtx = { sessionManager: { getCwd: () => path.join(root, "empty-project"), getSessionId: () => "s-empty" } };
  await events.get("before_agent_start")({ messageType: "user" }, otherCtx);
  assert.equal(events.get("context_with_system")({ messages: history }, otherCtx), undefined);

  // the pending block is per session: a second session's turn must not overwrite the first
  assert.match(events.get("context_with_system")({ messages: history }, ctx).messages[0].content[0].text, /<kanban project=/);

  // and the block is rebuilt every turn, so what turn 1 wrote is in turn 2's prompt
  await tools[0].execute("call-3", { action: "add", text: "fresh from turn one" }, null, null, { sessionManager: { getCwd: () => cwd } });
  await events.get("before_agent_start")({ messageType: "user" }, ctx);
  assert.match(events.get("context_with_system")({ messages: history }, ctx).messages[0].content[0].text, /fresh from turn one/);
  events.get("session_shutdown")({}, ctx);
  assert.equal(events.get("context_with_system")({ messages: history }, ctx), undefined, "a closed session keeps no block");

  await A.closeRuntime();
});

test("footer: two sessions in one cwd each get their own widget", async () => {
  process.env.KANBAN_HOME = home;
  const ext = (await import("../../extensions/kanban-v2.ts")).default;
  const tools = [];
  const events = new Map();
  ext({
    registerTool: (t) => tools.push(t),
    registerCommand: () => {},
    on: (name, cb) => events.set(name, cb),
  });

  // An empty board keeps the footer quiet on purpose, so make sure this one has a card.
  const added = await tools[0].execute("call-2", { action: "add", text: "footer card" }, null, null, {
    sessionManager: { getCwd: () => cwd },
  });
  assert.equal(added.isError, undefined, added.content[0].text);

  const widgets = new Map();
  const ctxFor = (sid) => ({
    hasUI: true,
    ui: { notify: () => {}, setWidget: (_key, value) => widgets.set(sid, value) },
    sessionManager: { getCwd: () => cwd, getSessionId: () => sid },
  });
  const ctxA = ctxFor("A");
  const ctxB = ctxFor("B");
  try {
    events.get("session_start")({}, ctxA);
    events.get("session_start")({}, ctxB);
    for (let i = 0; i < 100 && !(widgets.get("A") && widgets.get("B")); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.match(String(widgets.get("A")), /^PROJECT: /, "session A must get a footer");
    assert.match(String(widgets.get("B")), /^PROJECT: /, "session B must get a footer too");

    events.get("session_shutdown")({}, ctxA);
    assert.ok(widgets.get("B"), "closing session A must not clear session B's footer");
    assert.equal(widgets.get("A"), undefined, "session A's own footer is cleared on shutdown");
  } finally {
    // B's interval is unref()ed, but leaving it running leaks into the next test.
    events.get("session_shutdown")({}, ctxB);
    await A.closeRuntime();
  }
});

/** A pi-web holding one session in a given state: only the probe is answered here. */
function fakeProbe(state) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => state };
  };
  return { calls, fetch };
}
const idlePiWeb = () => fakeProbe({ running: false });
const busyPiWeb = () => fakeProbe({ running: true, state: { isPromptRunning: true } });

test("kanban: add session:self links the card to the host's own session", async () => {
  const own = { ...env, sessionId: "self-0001" };
  const out = await A.executeKanban({ action: "add", text: "self-add", session: "self" }, own);
  assert.equal(out.ok, true, out.text);
  const id = out.details.nextId - 1;
  assert.equal(out.details.cards.find((c) => c.id === id).sessionId, "self-0001");
});

test("kanban: add session:self without a host session id fails and creates no card", async () => {
  const before = (await A.executeKanban({ action: "list" }, env)).details.cards.length;
  const out = await A.executeKanban({ action: "add", text: "self-add-none", session: "self" }, env);
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /self needs the host's session id/);
  const after = (await A.executeKanban({ action: "list" }, env)).details.cards;
  assert.equal(after.length, before, "a refused add must not touch the board");
  assert.equal(after.some((c) => c.title === "self-add-none"), false);
});

test("kanban: a host session id sessionOf would reject is a refusal, not a throw", async () => {
  // self names whatever the host told us; if that is not a usable tag the caller gets the
  // same {ok:false} shape as "no id at all", because executeKanban never throws at a tool.
  const bad = { ...env, sessionId: "not a tag!" };
  const before = (await A.executeKanban({ action: "list" }, env)).details.cards.length;
  const out = await A.executeKanban({ action: "add", text: "self-add-bad", session: "self" }, bad);
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /not a usable tag/);
  assert.equal((await A.executeKanban({ action: "list" }, env)).details.cards.length, before);
});

test("kanban: edit session:self fills an unclaimed card with the host's id", async () => {
  const added = await A.executeKanban({ action: "add", text: "unclaimed" }, env);
  const id = added.details.nextId - 1;
  assert.equal(added.details.cards.find((c) => c.id === id).sessionId, null);
  const own = { ...env, sessionId: "self-0002" };
  const out = await A.executeKanban({ action: "edit", id, session: "self" }, own);
  assert.equal(out.ok, true, out.text);
  assert.equal(out.details.cards.find((c) => c.id === id).sessionId, "self-0002");
  assert.match(out.text, /edited #/);
  assert.doesNotMatch(out.text, /claimed anyway/);
});

test("kanban: edit session:self on a card we already own probes nothing", async () => {
  // The every-turn case: an agent re-stamping its own card must not depend on pi-web at all.
  // A busy fetch is passed so that a stray probe would be refused, not merely counted.
  const own = { ...env, sessionId: "self-0005" };
  const added = await A.executeKanban({ action: "add", text: "mine", session: "self" }, own);
  const id = added.details.nextId - 1;
  const piweb = busyPiWeb();
  const out = await A.executeKanban({ action: "edit", id, text: "mine again", session: "self" }, { ...own, fetch: piweb.fetch });
  assert.equal(out.ok, true, out.text);
  assert.equal(piweb.calls.length, 0, "editing our own card must not reach the network");
  const card = (await A.executeKanban({ action: "list" }, env)).details.cards.find((c) => c.id === id);
  assert.equal(card.title, "mine again");
  assert.equal(card.sessionId, "self-0005");
});

test("kanban: edit session:self may take a card whose owner is idle", async () => {
  const added = await A.executeKanban({ action: "add", text: "idle owner" }, env);
  const id = added.details.nextId - 1;
  await A.executeKanban({ action: "edit", id, session: "other-idle" }, env);
  const piweb = idlePiWeb();
  const own = { ...env, sessionId: "self-0003", fetch: piweb.fetch };
  const out = await A.executeKanban({ action: "edit", id, session: "self" }, own);
  assert.equal(out.ok, true, out.text);
  assert.equal(out.details.cards.find((c) => c.id === id).sessionId, "self-0003");
  assert.ok(piweb.calls.some((u) => /\/api\/agent\/other-idle\?systemPrompt=0$/.test(u)), "the owner is probed before the take");
});

test("kanban: edit session:self refuses a busy owner and leaves the card alone", async () => {
  const added = await A.executeKanban({ action: "add", text: "busy owner" }, env);
  const id = added.details.nextId - 1;
  await A.executeKanban({ action: "edit", id, session: "other-busy" }, env);
  const piweb = busyPiWeb();
  const own = { ...env, sessionId: "self-0004", fetch: piweb.fetch };
  const out = await A.executeKanban({ action: "edit", id, session: "self" }, own);
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /card #\d+ is in other-busy's turn; claim it only when it is idle/);
  const card = (await A.executeKanban({ action: "list" }, env)).details.cards.find((c) => c.id === id);
  assert.equal(card.sessionId, "other-busy", "a refused claim must not rewrite the session");
});

test("kanban: edit session:self takes an unprobeable card and says so", async () => {
  const added = await A.executeKanban({ action: "add", text: "unprobeable owner" }, env);
  const id = added.details.nextId - 1;
  await A.executeKanban({ action: "edit", id, session: "other-gone" }, env);
  const down = async () => { throw new Error("ECONNREFUSED"); };
  const own = { ...env, sessionId: "self-0005", fetch: down };
  const out = await A.executeKanban({ action: "edit", id, session: "self" }, own);
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /\(owner could not be probed; claimed anyway\)/);
  assert.equal(out.details.cards.find((c) => c.id === id).sessionId, "self-0005");
});

test("#90 deliverable list: grouped by verdict/archive, limit 0 flat, invalid limit", async () => {
  const p = "deliv-list-window";
  const card = await A.executeKanban({ action: "add", project: p, text: "list card" }, env);
  const cardId = card.details.cards.find((c) => c.title === "list card").id;
  for (let i = 1; i <= 25; i += 1) {
    const out = await A.executeDeliverable({ action: "add", project: p, text: `item-${i}`, cardId }, env);
    assert.equal(out.ok, true, out.text);
  }
  const rt = await A.kanbanRuntime();
  const { run } = await import("../../src/persistence/db.ts");
  const set = async (id, patch) => {
    const cur = R.getDeliverable(rt.db, p, id);
    const next = { ...cur.meta, ...patch };
    if (patch.verdict === "abort") next.archived = true;
    run(rt.db, "UPDATE deliverable SET meta_json = ? WHERE project_id = ? AND id = ?",
      JSON.stringify(next), p, id);
  };
  // 1-8 pending, 9-11 retake, 12-22 final, 23 pass, 24 abort, 25 archived.
  for (const id of [9, 10, 11]) await set(id, { verdict: "retake" });
  for (let id = 12; id <= 22; id += 1) await set(id, { verdict: "final" });
  await set(23, { verdict: "pass" });
  await set(24, { verdict: "abort" });
  await set(25, { archived: true });

  const row = (id, suffix = "") => `#${id} item-${id} card:#1${suffix}`;
  const header = "[project deliv-list-window] 25 deliverables（判定待ち 8 / 要修正 3 / 別カード 0 / アーカイブ待ち 11 / 通過 1 / アーカイブ済み 2）";
  const def = await A.executeDeliverable({ action: "list", project: p }, env);
  assert.equal(def.ok, true, def.text);
  const parts = def.text.split("\n\n");
  assert.equal(parts.length, 5, def.text);
  assert.equal(parts[0], header);
  assert.equal(parts[1], ["判定待ち 8件（全件）:", ...[8, 7, 6, 5, 4, 3, 2, 1].map((id) => row(id))].join("\n"));
  assert.equal(parts[2], ["要修正 3件（全件）:", ...[11, 10, 9].map((id) => row(id, " verdict:retake"))].join("\n"));
  const finalLines = parts[3].split("\n");
  assert.equal(finalLines[0], "アーカイブ待ち 11件（新しい10件）:");
  assert.deepEqual(finalLines.slice(1, 11), [22, 21, 20, 19, 18, 17, 16, 15, 14, 13].map((id) => row(id, " verdict:final")));
  assert.equal(finalLines[11], "（他に1件）");
  assert.equal(finalLines.length, 12);
  assert.equal(parts[4], "（全件は limit:0）");
  assert.doesNotMatch(def.text, /item-23|item-24|item-25|abort/, "pass/abort/archived は行に出ない");
  assert.equal(def.details.deliverables.length, 25, "details keeps all rows");

  const all = await A.executeDeliverable({ action: "list", project: p, limit: 0 }, env);
  assert.equal(all.ok, true, all.text);
  const flat = all.text.split("\n");
  assert.equal(flat[0], "[project deliv-list-window] 25 deliverables（全件）");
  assert.equal(flat.length, 26, "header + all 25 rows (abort is now archived)");
  assert.equal(flat[1], row(25, " arch"));
  assert.equal(flat[2], row(24, " verdict:abort arch"));
  assert.equal(flat[3], row(23, " verdict:pass"));
  assert.equal(flat[4], row(22, " verdict:final"));
  assert.equal(flat[25], row(1));
  assert.doesNotMatch(all.text, /判定待ち|要修正|省略/);

  const five = await A.executeDeliverable({ action: "list", project: p, limit: 5 }, env);
  assert.equal(five.ok, true, five.text);
  const parts5 = five.text.split("\n\n");
  assert.equal(parts5[0], header);
  assert.match(parts5[1], /^判定待ち 8件（全件）:/, "pending is never truncated by limit");
  assert.equal(parts5[2].split("\n").length, 4, "retake fits under limit 5");
  const fl5 = parts5[3].split("\n");
  assert.equal(fl5[0], "アーカイブ待ち 11件（新しい5件）:");
  assert.deepEqual(fl5.slice(1, 6), [22, 21, 20, 19, 18].map((id) => row(id, " verdict:final")));
  assert.equal(fl5[6], "（他に6件）");
  assert.equal(parts5[4], "（全件は limit:0）");

  const two = await A.executeDeliverable({ action: "list", project: p, limit: 2 }, env);
  assert.equal(two.ok, true, two.text);
  const parts2 = two.text.split("\n\n");
  assert.deepEqual(parts2[2].split("\n"), [
    "要修正 3件（新しい2件）:",
    row(11, " verdict:retake"),
    row(10, " verdict:retake"),
    "（他に1件）",
  ]);
  const fl2 = parts2[3].split("\n");
  assert.equal(fl2[0], "アーカイブ待ち 11件（新しい2件）:");
  assert.deepEqual(fl2.slice(1, 3), [row(22, " verdict:final"), row(21, " verdict:final")]);
  assert.equal(fl2[3], "（他に9件）");

  for (const bad of [-1, 1.5, Number.NaN]) {
    const r = await A.executeDeliverable({ action: "list", project: p, limit: bad }, env);
    assert.equal(r.ok, false, `limit=${bad} が通る`);
    assert.match(r.text, /limit/);
  }
});

test("#93 deliverable list: spin is its own bucket with the retake truncation rules", async () => {
  const p = "deliv-list-spin";
  const card = await A.executeKanban({ action: "add", project: p, text: "spin card" }, env);
  const cardId = card.details.cards.find((c) => c.title === "spin card").id;
  for (let i = 1; i <= 5; i += 1) {
    const out = await A.executeDeliverable({ action: "add", project: p, text: `spin-${i}`, cardId }, env);
    assert.equal(out.ok, true, out.text);
  }
  const rt = await A.kanbanRuntime();
  const { run } = await import("../../src/persistence/db.ts");
  for (const id of [2, 3, 4, 5]) {
    const cur = R.getDeliverable(rt.db, p, id);
    run(rt.db, "UPDATE deliverable SET meta_json = ? WHERE project_id = ? AND id = ?",
      JSON.stringify({ ...cur.meta, verdict: "spin" }), p, id);
  }
  const row = (id) => `#${id} spin-${id} card:#${cardId} verdict:spin`;
  const def = await A.executeDeliverable({ action: "list", project: p }, env);
  assert.equal(def.ok, true, def.text);
  const parts = def.text.split("\n\n");
  assert.equal(parts[0], `[project ${p}] 5 deliverables（判定待ち 1 / 要修正 0 / 別カード 4 / アーカイブ待ち 0 / 通過 0 / アーカイブ済み 0）`);
  assert.equal(parts[1], ["判定待ち 1件（全件）:", `#1 spin-1 card:#${cardId}`].join("\n"));
  assert.equal(parts[2], ["別カード 4件（全件）:", ...[5, 4, 3, 2].map(row)].join("\n"));

  const two = await A.executeDeliverable({ action: "list", project: p, limit: 2 }, env);
  assert.equal(two.ok, true, two.text);
  assert.deepEqual(two.text.split("\n\n")[2].split("\n"), [
    "別カード 4件（新しい2件）:",
    row(5),
    row(4),
    "（他に2件）",
  ]);

  const bad = await A.executeDeliverable({ action: "edit", project: p, id: 1, verdict: "hold" }, env);
  assert.equal(bad.ok, false, "旧 hold が通ってしまう");
  assert.match(bad.text, /verdict must be pass, retake, final, spin, abort or empty string/);
});
