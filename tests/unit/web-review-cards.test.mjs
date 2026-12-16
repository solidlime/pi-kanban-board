// #92: 成果物が紐付くカードは review: ラベル無しでも成果物タブに並ぶ。検索時はラベル検索のまま。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { createStore, reviewCards } = await import("../../web/src/store.ts");

const card = (id, labels = []) => ({ projectId: "demo", id, columnId: "todo", title: "c" + id, labels });
const deliv = (id, cardId) => ({ projectId: "demo", id, cardId, title: "d" + id, ref: "r" + id, kind: "file" });
const board = (cards, deliverables = [], extra = {}) => Object.assign(createStore(), {
  projectId: "demo",
  cards: Object.fromEntries(cards.map(c => ["demo#" + c.id, c])),
  deliverables,
}, extra);
const ids = s => reviewCards(s).map(c => c.id);

test("既定: 成果物が紐付くカードは review: ラベル無しでも出る", () => {
  const s = board([card(1, ["ui"]), card(2, ["review:qa"]), card(3)], [deliv(10, 1)]);
  assert.deepEqual(ids(s), [2, 1]);
});

test("成果物も review: ラベルも無いカードは出ない", () => {
  const s = board([card(1, ["ui"]), card(2)], [deliv(10, 1)]);
  assert.deepEqual(ids(s), [1]);
});

test("検索語あり: ラベル部分一致のみ（成果物紐付きだけでは出ない）", () => {
  const s = board([card(1, ["ui"]), card(2, ["review:qa"]), card(3, ["review:docs"])], [deliv(10, 1)], { delivFilter: "QA" });
  assert.deepEqual(ids(s), [2]);
});

test("eventsOpen の既定は false", () => {
  assert.equal(createStore().eventsOpen, false);
});
