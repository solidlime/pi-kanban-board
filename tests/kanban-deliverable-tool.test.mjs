// #92: 成果物を「カード」として投稿してしまう事故を、道具の形で断つ。
// `deliverable` は card を増やさない / deliv id が同番号の card を汚さない（id 空間が別）/
// remove の trash 規則は card と deliv の両方を見る / global は読み取り専用。
// HOME と KANBAN_PORT を差し替えるので本番の ~/.pi/kanban と 8789 には触れない。
// ボードは cards_*.mjs の流儀どおり seedBoard/readBoardAt で読み書きする（サーバを経由しない）。
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { readBoardAt, seedBoard, useKanban } from "./helpers/board.mjs";
import { settleMigration, useMigrate } from "./helpers/migrate.mjs";

const HOME_DIR = "/tmp/kb-deliv-tool-home";
rmSync(HOME_DIR, { recursive: true, force: true });
const KB = `${HOME_DIR}/.pi/kanban`;
const MEDIA = `${KB}/media`;
mkdirSync(`${KB}/sessions`, { recursive: true });
mkdirSync(MEDIA, { recursive: true });
mkdirSync(`${KB}/projects`, { recursive: true });
process.env.HOME = HOME_DIR;
// Windows: os.homedir() prefers USERPROFILE over HOME, so keep them in step.
process.env.USERPROFILE = process.env.HOME;
process.env.KANBAN_PORT = String(
	await new Promise((resolve) => {
		const s = createServer();
		s.listen(0, "127.0.0.1", () => {
			const { port } = s.address();
			s.close(() => resolve(port));
		});
	}),
);

const require = createRequire(import.meta.url);
const { createJiti } = require(
	process.env.KANBAN_JITI ?? createRequire(import.meta.url).resolve("jiti"),
);
const jiti = createJiti(import.meta.url);
const mod = await jiti.import(fileURLToPath(new URL("../extensions/kanban.ts", import.meta.url)));
useKanban(mod);
useMigrate(mod);
await settleMigration();

const tools = {};
const pi = {
	registerCommand() {},
	// #92: 登録順も固定する（kanban が先。tests/kanban-tool-schema.test.mjs が
	// ファイル内「最初の」parameters を kanban として切り出すため）。
	registerTool(def) {
		tools[def.name] = def;
	},
	appendEntry() {},
	on() {},
	sendUserMessage() {},
};
mod.default(pi);
assert.ok(tools.kanban, "kanban ツールが登録されている");
assert.ok(tools.deliverable, "deliverable ツールが登録されている");

// The project board the tool writes: boardPath("project", projectSlugOf(cwd)).
const SLUG = mod.projectSlugOf(process.cwd());
const BOARD = `${KB}/projects/${SLUG}.json`;

const SID = "deliv-tool-session";
const ctx = {
	hasUI: false,
	isIdle: () => true,
	ui: { notify() {}, setWidget() {} },
	sessionManager: { getSessionId: () => SID, getEntries: () => [] },
};
const run = (params) => tools.deliverable.execute("c", { scope: "project", ...params }, undefined, undefined, ctx);
const textOf = (r) => r.content.map((c) => c.text).join("\n");

// 画像は中身を見ない（拡張子とサイズだけ）。実体のあるファイルならよい。
const SHOT = `${HOME_DIR}/shot.png`;
writeFileSync(SHOT, Buffer.alloc(64));

const failures = [];
let passed = 0;
async function check(name, fn) {
	try {
		await fn();
		passed += 1;
	} catch (err) {
		failures.push(`${name}: ${err.message}`);
	}
}

// --- 1. add は deliv 行を作り、card は増えない ---------------------------------
await check("add: cardId が無ければ拒否する", async () => {
	const r = await run({ action: "add", text: "no-card.pdf" });
	assert.equal(r.isError, true, textOf(r));
	assert.match(textOf(r), /cardId/);
});

await check("add: カードを増やさず deliv 行が 1 本できる（cardId 必須）", async () => {
	const c = await tools.kanban.execute("c", { action: "add", scope: "project", text: "work I owe" }, undefined, undefined, ctx);
	assert.notEqual(c.isError, true, textOf(c));
	const r = await run({ action: "add", text: "report.pdf", cardId: 1 });
	assert.notEqual(r.isError, true, textOf(r));
	assert.match(textOf(r), /deliverable #1/, textOf(r));
	const b = readBoardAt(BOARD);
	assert.equal(b.deliverables.length, 1, JSON.stringify(b.deliverables));
	assert.equal(b.cards.length, 1, `card が増えている: ${JSON.stringify(b.cards)}`);
	assert.equal(b.deliverables[0].text, "report.pdf");
	assert.equal(b.deliverables[0].cardId, 1);
	assert.equal(typeof b.deliverables[0].at, "number", "at が入っていない（band が並べられない）");
});

// --- 2. edit は text だけ差し替える ---------------------------------------------
await check("edit: text だけ替わり at は据え置き", async () => {
	const before = readBoardAt(BOARD).deliverables[0];
	const r = await run({ action: "edit", id: 1, text: "report-v2.pdf" });
	assert.notEqual(r.isError, true, textOf(r));
	const after = readBoardAt(BOARD).deliverables[0];
	assert.equal(after.text, "report-v2.pdf");
	assert.equal(after.at, before.at, "at が書き換わっている");
});

await check("edit: 空 text は書かない", async () => {
	const r = await run({ action: "edit", id: 1, text: "  " });
	assert.equal(r.isError, true);
	assert.match(textOf(r), /non-empty text/);
	assert.equal(readBoardAt(BOARD).deliverables[0].text, "report-v2.pdf");
});

// --- 3. id 空間の罠: 同番号の card があっても deliv 側にだけ付く -----------------
// ここが今回の核心。attachImage(b, delivId, …) を流用すると card #1 に静かに付いていた。
await check("card #1 が既にある（deliv #1 と同番号）", async () => {
	const b = readBoardAt(BOARD);
	assert.equal(b.cards.length, 1);
	assert.equal(b.cards[0].id, 1);
});

await check("img: deliv #1 にだけ付き、同番号の card #1 は汚れない", async () => {
	const r = await run({ action: "img", id: 1, image: SHOT });
	assert.notEqual(r.isError, true, textOf(r));
	assert.match(textOf(r), /to deliverable #1/, textOf(r));
	const b = readBoardAt(BOARD);
	assert.equal(b.cards[0].img, undefined, `card #1 に付いている: ${b.cards[0].img}`);
	assert.match(b.deliverables[0].img ?? "", /^1-[0-9a-f]{8}\.png$/, `deliv #1: ${b.deliverables[0].img}`);
	assert.equal(existsSync(`${MEDIA}/${b.deliverables[0].img}`), true, "media/ に実体が無い");
});

await check("ref: allowlist 内なら deliv 側に file:<abs>（card は汚れない）", async () => {
	mkdirSync(`${HOME_DIR}/workspace`, { recursive: true });
	const view = `${HOME_DIR}/workspace/view.md`;
	writeFileSync(view, "# ok\n");
	const r = await run({ action: "ref", id: 1, image: view });
	assert.notEqual(r.isError, true, textOf(r));
	const b = readBoardAt(BOARD);
	assert.match(b.deliverables[0].img ?? "", /,file:.*view\.md$/, `deliv #1: ${b.deliverables[0].img}`);
	assert.equal(b.cards[0].img, undefined, `card #1 に付いている: ${b.cards[0].img}`);
});

await check("ref: allowlist の外は書かない（帯が永久 403 になる path を残さない）", async () => {
	const r = await run({ action: "ref", id: 1, image: SHOT });
	assert.equal(r.isError, true);
	assert.match(textOf(r), /allowlist/);
	assert.doesNotMatch(readBoardAt(BOARD).deliverables[0].img ?? "", /shot\.png/, "拒否した path が入っている");
});

// --- 4. list: global は <slug>/<id> で出す --------------------------------------
await check("list global: slug/id で並び、project の list は #id", async () => {
	const g = await run({ action: "list", scope: "global" });
	assert.notEqual(g.isError, true, textOf(g));
	assert.match(textOf(g), new RegExp(`${SLUG}/1\\s+report-v2\\.pdf`), textOf(g));
	const p = await run({ action: "list" });
	assert.match(textOf(p), /#1\s+report-v2\.pdf/, textOf(p));
	// カードは成果物の一覧に出ない（2 つの空間は混ざらない）。
	assert.doesNotMatch(textOf(g), /work I owe/, textOf(g));
});

await check("global への書き込みは拒否", async () => {
	for (const params of [{ action: "add", text: "x" }, { action: "remove", id: 1 }, { action: "img", id: 1, image: SHOT }]) {
		const r = await run({ ...params, scope: "global" });
		assert.equal(r.isError, true, `${params.action} が通ってしまう`);
		assert.match(textOf(r), /global board is read-only/);
	}
});

// --- 5. remove の trash 規則: card と deliv の両方が見る ------------------------
// media/shared.png は card #1 と deliv #1 の両方が表示している。
// media/own.png は deliv #2 だけ。deliv #1 を消しても shared.png は残り、
// deliv #2 を消すと own.png は .trash へ移る。
writeFileSync(`${MEDIA}/shared.png`, "shared");
writeFileSync(`${MEDIA}/own.png`, "own");
seedBoard(BOARD, {
	cards: [{ id: 1, text: "work I owe", col: "todo", img: "shared.png" }],
	nextId: 2,
	deliverables: [
		{ id: 1, text: "kept by the card", at: 1, img: "shared.png" },
		{ id: 2, text: "gone", at: 2, img: "own.png" },
	],
	delivNextId: 3,
});
const trashed = () => {
	try {
		return readdirSync(`${MEDIA}/.trash`);
	} catch {
		return [];
	}
};

await check("remove: 別 owner（card）がまだ見ている media は消えない", async () => {
	const r = await run({ action: "remove", id: 1 });
	assert.notEqual(r.isError, true, textOf(r));
	const b = readBoardAt(BOARD);
	assert.deepEqual(b.deliverables.map((d) => d.id), [2], JSON.stringify(b.deliverables));
	assert.equal(existsSync(`${MEDIA}/shared.png`), true, "card #1 がまだ見ているのに消えた");
	assert.deepEqual(trashed(), [], "まだ見られている media が .trash に移った");
});

await check("remove: 誰も見ていない media は .trash に移る", async () => {
	const r = await run({ action: "remove", id: 2 });
	assert.notEqual(r.isError, true, textOf(r));
	assert.equal(existsSync(`${MEDIA}/own.png`), false, "media/ に残っている");
	assert.equal(trashed().some((n) => n.endsWith("own.png")), true, `.trash: ${trashed().join(",")}`);
	assert.equal(readBoardAt(BOARD).deliverables.length, 0);
});

await check("remove: 無い id は 404 相当で、他を消さない", async () => {
	const r = await run({ action: "remove", id: 99 });
	assert.equal(r.isError, true);
	assert.match(textOf(r), /no deliverable with id 99/);
	assert.equal(existsSync(`${MEDIA}/shared.png`), true);
});

// --- 5.5. 明示アーカイブ（#85） ------------------------------------------------
await check("archived: add で付け、edit で外し、text 編集では保持される", async () => {
	const added = await run({ action: "add", text: "archived.pdf", cardId: 1, archived: true });
	assert.notEqual(added.isError, true, textOf(added));
	const b = readBoardAt(BOARD);
	const d = b.deliverables.find((x) => x.text === "archived.pdf");
	assert.equal(d.archived, true, "add の archived が保存されない");
	const id = d.id;
	const off = await run({ action: "edit", id, archived: false });
	assert.notEqual(off.isError, true, textOf(off));
	const after = readBoardAt(BOARD).deliverables.find((x) => x.id === id);
	assert.equal(after.archived, false, "edit で archived を外せない");
	assert.equal(after.text, "archived.pdf", "archived だけの edit で text が消えた");
	const on = await run({ action: "edit", id, text: "renamed.pdf", archived: true });
	assert.notEqual(on.isError, true, textOf(on));
	const both = readBoardAt(BOARD).deliverables.find((x) => x.id === id);
	assert.equal(both.text, "renamed.pdf");
	assert.equal(both.archived, true);
});

// --- 5.6. 編集拡張: cardId / verdict / comment（#86） --------------------------
await check("#86 v1 edit/add: cardId 付け替え・0で解除・不在カード拒否、verdict/comment の設定と空で削除", async () => {
	const cardId = readBoardAt(BOARD).cards[0].id;
	const added = await run({ action: "add", text: "meta.pdf", cardId, verdict: "pass", comment: "memo" });
	assert.notEqual(added.isError, true, textOf(added));
	let d = readBoardAt(BOARD).deliverables.find((x) => x.text === "meta.pdf");
	assert.equal(d.cardId, cardId, "add の cardId が保存されない");
	assert.equal(d.meta?.verdict, "pass", "add の verdict が meta.verdict に入らない");
	assert.equal(d.meta?.comment, "memo", "add の comment が meta.comment に入らない");

	const missingAdd = await run({ action: "add", text: "ghost.pdf", cardId: 9999 });
	assert.equal(missingAdd.isError, true, "存在しないカードへの add が通る");
	const missingEdit = await run({ action: "edit", id: d.id, cardId: 9999 });
	assert.equal(missingEdit.isError, true, "存在しないカードへの edit が通る");
	assert.match(textOf(missingEdit), /card/);
	assert.equal(readBoardAt(BOARD).deliverables.find((x) => x.id === d.id).cardId, cardId, "拒否した edit が紐付けを変えた");

	const c2 = await tools.kanban.execute("c", { action: "add", scope: "project", text: "second card" }, undefined, undefined, ctx);
	assert.notEqual(c2.isError, true, textOf(c2));
	const c2id = readBoardAt(BOARD).cards.find((c) => c.text === "second card").id;
	const moved = await run({ action: "edit", id: d.id, cardId: c2id });
	assert.notEqual(moved.isError, true, textOf(moved));
	d = readBoardAt(BOARD).deliverables.find((x) => x.id === d.id);
	assert.equal(d.cardId, c2id, "付け替えができない");

	const off = await run({ action: "edit", id: d.id, cardId: 0 });
	assert.equal(off.isError, true, "cardId=0 で紐付けが外れてしまう");
	assert.match(textOf(off), /cardId/);
	d = readBoardAt(BOARD).deliverables.find((x) => x.id === d.id);
	assert.equal(d.cardId, c2id, "拒否した edit が紐付けを変えた");

	const vclear = await run({ action: "edit", id: d.id, verdict: "" });
	assert.notEqual(vclear.isError, true, textOf(vclear));
	d = readBoardAt(BOARD).deliverables.find((x) => x.id === d.id);
	assert.equal(d.meta?.verdict, undefined, "空 verdict で meta.verdict が消えない");
	assert.equal(d.meta?.comment, "memo", "verdict だけの edit で comment が消えた");

	const cclear = await run({ action: "edit", id: d.id, comment: "" });
	assert.notEqual(cclear.isError, true, textOf(cclear));
	d = readBoardAt(BOARD).deliverables.find((x) => x.id === d.id);
	assert.equal(d.meta?.comment, undefined, "空 comment で meta.comment が消えない");

	const invalid = await run({ action: "edit", id: d.id, verdict: "hold" });
	assert.equal(invalid.isError, true, "未知の verdict が通る");
});

// --- 6. ツール本体の最小限の説明（初見で出力用と分かる） -----------------------
await check("#90 の流儀: deliverable の description は 4 ブロック + 全パラメータに description", () => {
	const desc = tools.deliverable.description;
	for (const marker of ["Output you want the user to see", "Actions:", "A deliverable is a deliv row, not a card", "scope picks the board:"]) {
		assert.ok(desc.includes(marker), `説明に "${marker}" が無い`);
	}
	assert.match(desc, /do not create a TODO card for output/);
});

// #72: 投稿基準（ref 必須・命名・タイトル・自動判定なし）は説明文に書く。エージェントが読むのは
// 説明文だけで、ここに無い基準は守られない。v1（kanban.ts、このテストが読み込む方）と v2
// （kanban-v2.ts、実際に pi が読み込む方）が同じ 4 点を持つこと。
await check("#72 投稿基準: deliverable の説明文に ref 必須・命名・タイトル・自動判定なしを持つ", () => {
  const v2src = readFileSync(new URL("../extensions/kanban-v2.ts", import.meta.url), "utf8");
  const markers = [
    "Posting standard:",
    "a real, previewable file",
    "stable name plus a version token",
    "not the filename again",
    "Nothing judges quality for you",
  ];
  for (const [who, src] of [["v1", tools.deliverable.description], ["v2", v2src]]) {
    for (const marker of markers) assert.ok(src.includes(marker), who + " の説明に " + marker + " が無い");
  }
});

for (const f of failures) console.error(`FAIL ${f}`);
console.log(`${passed} passed, ${failures.length} failed`);
// HTTP サーバはモジュール読み込みで listen している。明示終了（他のテストと同じ）。
setTimeout(() => process.exit(failures.length === 0 ? 0 : 1), 100);
