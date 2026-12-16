// #90: the tool a fresh agent meets must say what it is before it says how. The description is
// four blocks (what it is / actions / deliverables-are-not-cards / which board) and every
// parameter carries its own description, so the normalization rules stopped being a wall of text.
// Same style as tests/kanban-global-readonly.test.mjs: the schema is read out of the source, so
// no server and no jiti load is needed to pin it.
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(fileURLToPath(new URL("../extensions/kanban.ts", import.meta.url)), "utf8");

const START = SOURCE.indexOf("parameters: Type.Object({");
const END = SOURCE.indexOf("async execute(", START);
if (START < 0 || END < 0) throw new Error("kanban ツールの parameters が見つからない");
const PARAMS = SOURCE.slice(START, END);

const DESC_START = SOURCE.indexOf('label: "Kanban board"');
const DESC_END = SOURCE.indexOf("parameters: Type.Object({", DESC_START);
const DESC = SOURCE.slice(DESC_START, DESC_END);

/** 説明本文の実文字列。`label:` 以降のコード片から文字列リテラルだけを抜いて連結する。 */
const descText = () => {
	const body = DESC.slice(DESC.indexOf("description:"));
	return [...body.matchAll(/"([^"]*)"/g)]
		.map((m) => m[1])
		.join("")
		.replaceAll(String.fromCharCode(92) + "n", String.fromCharCode(10));
};

/** `\t\t\tname: ...` の並びから、各パラメータの宣言テキストを取り出す。 */
const paramBlocks = () => {
	const heads = [...PARAMS.matchAll(/^\t{3}(\w+):/gm)];
	return heads.map((m, i) => ({
		name: m[1],
		body: PARAMS.slice(m.index, heads[i + 1]?.index ?? PARAMS.length),
	}));
};

test("#90 ツール説明は 4 ブロック構成のまま", () => {
	for (const marker of ["Shared kanban board for this project", "Actions:", "A deliverable is not a card", "scope picks the board:"])
		assert.ok(DESC.includes(marker), `説明に "${marker}" が無い`);
	// #96: 添付の細目は image パラメータの description へ移した（説明本文の圧縮のため）。
	assert.match(PARAMS, /\.html opens in a sandboxed iframe/, "添付の説明が消えた");
});

test("#96 説明本文は 900 文字以下", () => {
	const text = descText();
	assert.ok(text.length > 300, `切り出しが壊れている（${text.length} 文字）`);
	assert.ok(text.length <= 900, `説明本文が ${text.length} 文字（上限 900）`);
	assert.ok(text.split("\n").length <= 4, `段落が ${text.split("\n").length} 個（上限 4）`);
});

test("#96 行動規則は説明かパラメータ説明のどちらかに残る", () => {
	const all = DESC + PARAMS;
	const rules = {
		"1 枚 = 1 つの約束": /one card per promise/,
		"done は本当に動いたときだけ": /done only when (it|the thing) actually works/,
		"list": /Actions:.*\blist\b/,
		"add": /\badd creates/,
		"move": /\bmove sets (its )?col/,
		"edit は列と owner を変えない": /edit rewrites[^;]*\(column,? ?(and )?owner stay\)/,
		"remove": /\bremove deletes/,
		"check": /\bcheck (returns|self-tests)/,
		"resume は doing-loop halt": /\bresume clears a doing-loop halt/,
		"url": /\burl returns/,
		"img はコピー": /\bimg copies/,
		"ref は参照": /\bref (stores|attaches|keeps)/,
		"serve roots 配下のみ": /under the serve roots/,
		"deliverable はカードではない": /A deliverable is not a card/,
		"deliverable 列は無い": /No column is called deliverable/,
		"scope project は既定でリポジトリ共有": /project \(default[^)]*shared by every session/,
		"scope global は読み取り専用": /global \(read-only/,
		"id はボードごと": /per board/,
		"per-session ボードは無い": /There is no per-session board/,
	};
	for (const [label, re] of Object.entries(rules)) assert.match(all, re, `${label} の規則が消えた`);
});

test("#90 ツール説明は存在しない session ボードを案内しない（#17 で廃止）", () => {
	assert.doesNotMatch(DESC, /'session' \(this conversation/, "session ボードを有効値として案内している");
	assert.match(DESC, /There is no per-session board/, "session が無いことを書いていない");
	// スキーマも 2 値のまま: 400 SESSION_SCOPE_GONE を返す HTTP と食い違わせない。
	assert.match(PARAMS, /Type\.Union\(\[Type\.Literal\("global"\), Type\.Literal\("project"\)\]/, "scope の Union が project/global でない");
	assert.doesNotMatch(PARAMS, /Type\.Literal\("session"\)/, "scope に session が生えている");
});

test("#90 すべてのパラメータに description がある", () => {
	const blocks = paramBlocks();
	assert.equal(blocks.length, 13, `パラメータが ${blocks.length} 個（切り出しが壊れている）`);
	for (const { name, body } of blocks) assert.ok(body.includes("description:"), `${name} に description が無い`);
});

// #30: a leading "!3" in the text is v1 quick-add for ESTIMATE, but agents kept reading it as
// priority. The field that carries priority is `priority`, so the text parameter has to say so.
test("#30 add の quick-add は estimate であり priority ではないと説明に書いてある", () => {
	const v2 = readFileSync(fileURLToPath(new URL("../extensions/kanban-v2.ts", import.meta.url)), "utf8");
	const start = v2.indexOf("parameters: Type.Object({");
	const block = v2.slice(start, v2.indexOf("async execute(", start));
	assert.match(block, /!N — which is ESTIMATE, not priority/, "text パラメータが !N の罠を書いていない");
});

// #84: 機能追加に説明文を追従させる（v1 / v2 の登録箇所すべて）。
test("#84 deliverable の説明に添付 src を ref に渡せることを書く", () => {
	const v2 = readFileSync(fileURLToPath(new URL("../extensions/kanban-v2.ts", import.meta.url)), "utf8");
	for (const [name, src] of [["v1", SOURCE], ["v2", v2]]) {
		const start = src.indexOf('name: "deliverable"');
		assert.ok(start > 0, `${name} に deliverable ツールが無い`);
		const block = src.slice(start, src.indexOf("async execute(", start));
		assert.ok(block.includes("/api/attachments/"), `${name} の deliverable 説明に添付 src の案内が無い`);
	}
});

// #86: deliverable edit の拡張（cardId / verdict / comment）を v1 / v2 の説明に載せる。
test("#86 deliverable の説明と引数に cardId・verdict・comment を書く", () => {
	const v2 = readFileSync(fileURLToPath(new URL("../extensions/kanban-v2.ts", import.meta.url)), "utf8");
	for (const [name, src] of [["v1", SOURCE], ["v2", v2]]) {
		const start = src.indexOf('name: "deliverable"');
		assert.ok(start > 0, name + " に deliverable ツールが無い");
		const block = src.slice(start, src.indexOf("async execute(", start));
		for (const marker of ["cardId", "verdict", "comment"]) {
			assert.ok(block.includes(marker), name + " の deliverable 説明に " + marker + " が無い");
		}
		assert.doesNotMatch(block, /0 clears/, name + " に廃止した cardId=0 解除の説明が残っている");
		assert.match(block, /empty string clears/, name + " に空文字で解除する説明が無い");
		for (const v of ["pass", "retake", "final", "abort"]) {
			assert.ok(block.includes(v), name + " の verdict 説明に " + v + " が無い");
		}
	}
});

// #87: adding or reparenting a deliverable resets the card verdict.
test("#87 deliverable の説明にカード判定リセットを書く", () => {
	const v2 = readFileSync(fileURLToPath(new URL("../extensions/kanban-v2.ts", import.meta.url)), "utf8");
	for (const [name, src] of [["v1", SOURCE], ["v2", v2]]) {
		const start = src.indexOf('name: "deliverable"');
		assert.ok(start > 0, name + " に deliverable ツールが無い");
		const block = src.slice(start, src.indexOf("async execute(", start));
		assert.match(block, /Adding or reparenting a deliverable resets that card's verdict to unjudged/, name + " にカード判定リセットの説明が無い");
	}
});

// #88: add は cardId 必須、edit で解除不可（付け替えは可）。
test("#88 deliverable の説明に cardId 必須・解除不可を書く", () => {
	const v2 = readFileSync(fileURLToPath(new URL("../extensions/kanban-v2.ts", import.meta.url)), "utf8");
	for (const [name, src] of [["v1", SOURCE], ["v2", v2]]) {
		const start = src.indexOf('name: "deliverable"');
		assert.ok(start > 0, name + " に deliverable ツールが無い");
		const block = src.slice(start, src.indexOf("async execute(", start));
		assert.match(block, /add requires cardId/, name + " に add の cardId 必須が書かれていない");
		assert.match(block, /cannot detach/, name + " に edit で解除不可が書かれていない");
	}
});

// #90: list は既定で新しい20件、limit:0 で全件、行末に verdict:/arch ラベル。
test("#90 deliverable の説明と引数に limit と表示ラベルを書く", () => {
	const v2 = readFileSync(fileURLToPath(new URL("../extensions/kanban-v2.ts", import.meta.url)), "utf8");
	for (const [name, src] of [["v1", SOURCE], ["v2", v2]]) {
		const start = src.indexOf('name: "deliverable"');
		assert.ok(start > 0, name + " に deliverable ツールが無い");
		const block = src.slice(start, src.indexOf("async execute(", start));
		assert.match(block, /limit: Type\.Optional\(Type\.Number/, name + " に limit 引数が無い");
		assert.match(block, /list is grouped/, name + " の説明にバケット分けが無い");
		assert.match(block, /newest 10/i, name + " の説明に既定10件が無い");
		assert.match(block, /limit:0 lists everything flat/, name + " の説明に limit:0 の全件フラット表示が無い");
		assert.match(block, /abort omitted/, name + " の説明に中止の除外が無い");
		assert.match(block, /verdict:/, name + " の説明に verdict: ラベルが無い");
		assert.match(block, /arch/, name + " の説明に arch ラベルが無い");
	}
});

test("#84 kanban の blocked にカード側フィールド名 blockedReason を注記する", () => {
	const v2 = readFileSync(fileURLToPath(new URL("../extensions/kanban-v2.ts", import.meta.url)), "utf8");
	const v2Start = v2.indexOf("parameters: Type.Object({");
	const v2Params = v2.slice(v2Start, v2.indexOf("async execute(", v2Start));
	const v2DescStart = v2.indexOf('label: "Kanban board (v2)"');
	const v2Desc = v2.slice(v2DescStart, v2Start);
	for (const [name, text] of [["v1", DESC + PARAMS], ["v2", v2Desc + v2Params]]) {
		assert.ok(text.includes("blockedReason"), `${name} の kanban 説明/blocked 引数に blockedReason が無い`);
	}
});

test("#84 v1 kanban の説明文に edit の handover を含める", () => {
	assert.match(DESC, /edit rewrites[^;]*handover/, "v1 の edit 対象フィールド一覧に handover が無い");
});
