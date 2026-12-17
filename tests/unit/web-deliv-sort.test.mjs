// 成果物パネルの並びと絞込は store の純粋関数。API の返す順に頼らず、id で決める。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { createStore, panelDeliverables } = await import("../../web/src/store.ts");

const del = (id, title) => ({ projectId: "demo", id, title, ref: `r${id}`, kind: "file" });
const withItems = (ids, extra = {}) => {
  const s = createStore();
  s.deliverables = ids.map(n => del(n, n === 9 ? "Design Doc" : `成果物 ${n}`));
  return Object.assign(s, extra);
};

test("既定は新→旧（id 降順）", () => {
  const s = withItems([3, 1, 2]);
  assert.equal(s.delSort, "new");
  assert.deepEqual(panelDeliverables(s).map(d => d.id), [3, 2, 1]);
});

test("old は id 昇順", () => {
  assert.deepEqual(panelDeliverables(withItems([3, 1, 2], { delSort: "old" })).map(d => d.id), [1, 2, 3]);
});

test("id は数値で比べる（文字列比較だと 10 が 9 より前に来る）", () => {
  assert.deepEqual(panelDeliverables(withItems([10, 9, 2], { delSort: "old" })).map(d => d.id), [2, 9, 10]);
  assert.deepEqual(panelDeliverables(withItems([10, 9, 2])).map(d => d.id), [10, 9, 2]);
});

test("並べ替えは元の配列を壊さない", () => {
  const s = withItems([3, 1, 2]);
  panelDeliverables(s);
  assert.deepEqual(s.deliverables.map(d => d.id), [3, 1, 2]);
});

test("検索語があるときは title の部分一致だけ（大小無視）", () => {
  const s = withItems([1, 9, 2], { q: "design" });
  assert.deepEqual(panelDeliverables(s).map(d => d.id), [9]);
  // 絞込でも並びは同じ規則
  assert.deepEqual(panelDeliverables(withItems([1, 9, 2], { q: "成果", delSort: "old" })).map(d => d.id), [1, 2]);
});

test("一致0件は空、空白だけの検索語は絞り込まない", () => {
  assert.deepEqual(panelDeliverables(withItems([1, 2], { q: "nope" })), []);
  assert.deepEqual(panelDeliverables(withItems([1, 2], { q: "   " })).map(d => d.id), [2, 1]);
});

// —— レビュー盤（成果物タブ）: 並びは id だけで、判定は「絞る」だけ。判定を入れたカードが
// 先頭に寄る、という実機報告（#57）の再発をここで止める。
const { reviewCards, verdictShown } = await import("../../web/src/store.ts");

const card = (id, labels = []) => ({ projectId: "demo", id, columnId: "todo", title: `c${id}`, labels });
const board = (cards, extra = {}) => Object.assign(createStore(), {
  projectId: "demo",
  cards: Object.fromEntries(cards.map(c => [`demo#${c.id}`, c])),
}, extra);
const ids = s => reviewCards(s).map(c => c.id);

test("レビュー盤: 既定は review: ラベルのカードを新→旧", () => {
  assert.equal(createStore().delivVerdict, "all");
  const s = board([card(1, ["review:qa"]), card(2, ["ui"]), card(3, ["review:qa", "docs"])]);
  assert.deepEqual(ids(s), [3, 1]);
  assert.deepEqual(ids({ ...s, delSort: "old" }), [1, 3]);
});

test("レビュー盤: 判定の有無は並びに影響しない（回帰）", () => {
  const plain = [card(1, ["review:qa"]), card(2, ["review:qa"]), card(3, ["review:qa"])];
  const before = ids(board(plain));
  // 真ん中に判定を入れる: 同じカード集合のまま1枚だけ書き換える
  const one = [plain[0], { ...plain[1], labels: ["review:qa", "pass"] }, plain[2]];
  assert.deepEqual(ids(board(one)), before);
  // 全員判定済みでも混在でも、並びは id の順のまま（判定はアーカイブに影響しない）
  assert.deepEqual(ids(board(plain.map(c => ({ ...c, labels: ["review:qa", "pass"] })))), before);
  assert.deepEqual(ids(board(one, { delSort: "old" })), [1, 2, 3]);
});

test("レビュー盤: 判定フィルタは絞るだけで、残りの並びは変えない", () => {
  const cards = [
    card(1, ["review:qa", "pass"]), card(2, ["review:qa"]),
    card(3, ["review:qa", "retake"]), card(4, ["review:qa"]),
  ];
  const dl = cards.map(c => ({ ...del(100 + c.id, "x"), cardId: c.id }));
  assert.deepEqual(ids(board(cards, { delivVerdict: "all", deliverables: dl })), [4, 3, 2, 1]);
  assert.deepEqual(ids(board(cards, { delivVerdict: "judged", deliverables: dl })), [3, 1]);
  assert.deepEqual(ids(board(cards, { delivVerdict: "unjudged", deliverables: dl })), [4, 2]);
});

test("レビュー盤: 判定フィルタは絞込語と重ねて効く", () => {
  const cards = [card(1, ["review:qa", "pass"]), card(2, ["review:ui"]), card(3, ["review:qa"])];
  const dl = cards.map(c => ({ ...del(100 + c.id, "x"), cardId: c.id }));
  assert.deepEqual(ids(board(cards, { delivFilter: "qa", delivVerdict: "unjudged", deliverables: dl })), [3]);
  assert.deepEqual(ids(board(cards, { delivFilter: "QA", delivVerdict: "judged", deliverables: dl })), [1]);
});

test("レビュー盤: 成果物なしは未判定フィルタに出さない（判定対象がない）", () => {
  const cards = [card(1, ["review:qa"]), card(2, ["review:qa"])];
  const dl = [{ ...del(101, "x"), cardId: 1 }];
  assert.deepEqual(ids(board(cards, { delivVerdict: "all", deliverables: dl })), [2, 1], "すべて では今までどおり両方");
  assert.deepEqual(ids(board(cards, { delivVerdict: "unjudged", deliverables: dl })), [1], "未判定には成果物があるものだけ");
});

test("verdictShown: all は素通し、judged/unjudged は判定の有無で分かれる", () => {
  assert.equal(verdictShown("pass", "all"), true);
  assert.equal(verdictShown(null, "all"), true);
  assert.equal(verdictShown("pass", "judged"), true);
  assert.equal(verdictShown(null, "judged"), false);
  assert.equal(verdictShown("final", "unjudged"), false);
  assert.equal(verdictShown(null, "unjudged"), true);
});

// —— 判定の語彙に「中止（abort）」が加わった。表示順は配列順＝複数ラベル時の優先順位。
const { verdictOf, deliverableVerdictOf, VERDICTS } = await import("../../web/src/store.ts");

test("判定は 通過 → 要修正 → 確定 → 別カード → 中止 の 5 語で、中止 も読める", () => {
  assert.deepEqual(VERDICTS.map(v => v.text), ["通過", "要修正", "確定", "別カード", "中止"]);
  assert.deepEqual(VERDICTS.map(v => v.label), ["pass", "retake", "final", "spin", "abort"]);
  assert.equal(verdictOf(card(1, ["review:qa", "abort"])), "abort");
  assert.equal(deliverableVerdictOf({ meta: { verdict: "abort" } }), "abort");
  assert.equal(verdictOf(card(1, ["abort", "pass"])), "pass", "2 つ付いていたら配列の先の方を採る");
  assert.equal(verdictOf(card(1, ["abort", "final"])), "final", "中止 は確定 より後（末尾）");
  assert.equal(verdictOf(card(1, ["spin"])), "spin", "別カード も読める");
  assert.equal(deliverableVerdictOf({ meta: { verdict: "spin" } }), "spin");
  assert.equal(verdictOf(card(1, ["abort", "spin"])), "spin", "別カード は中止 より先");
  assert.equal(verdictOf(card(1, ["spin", "final"])), "final", "確定 は別カード より先");
});

test("理由が要る判定は 要修正・中止 だけ（#104 コメント必須）", async () => {
  const { needsComment } = await import("../../web/src/store.ts");
  assert.equal(needsComment("retake"), true);
  assert.equal(needsComment("abort"), true);
  assert.equal(needsComment("pass"), false);
  assert.equal(needsComment("final"), false);
  assert.equal(needsComment("spin"), false);
  assert.equal(needsComment(null), false);
});
