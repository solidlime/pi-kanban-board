// #98: 詳細表のヘッダークリック列ソート。比較キーは純関数に切り出し、安定性と null/空の末尾を固定する。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { createStore, sortReviewRows } = await import("../../web/src/store.ts");

const row = (over = {}) => ({
  title: "t", cardTitle: "", col: "", colIndex: -1, verdict: null,
  comment: "", updatedAt: "", updatedId: 1, ...over,
});
const ids = rows => rows.map(r => r.id);

test("delCol='' は元順のコピーを返し、元配列を壊さない", () => {
  const rows = [{ ...row(), id: 3 }, { ...row(), id: 1 }, { ...row(), id: 2 }];
  const out = sortReviewRows(rows, "", "asc");
  assert.deepEqual(ids(out), [3, 1, 2]);
  assert.notEqual(out, rows);
  assert.deepEqual(ids(rows), [3, 1, 2]);
});

test("既定の delCol は '' で delColDir は asc", () => {
  const s = createStore();
  assert.equal(s.delCol, "");
  assert.equal(s.delColDir, "asc");
});

test("title は markup を剥がし数値を numeric 比較、desc で反転", () => {
  const rows = [
    { ...row(), id: "a", title: "**成果物 10**" },
    { ...row(), id: "b", title: "成果物 2" },
    { ...row(), id: "c", title: "<b>成果物 1</b>" },
  ];
  assert.deepEqual(ids(sortReviewRows(rows, "title", "asc")), ["c", "b", "a"]);
  assert.deepEqual(ids(sortReviewRows(rows, "title", "desc")), ["a", "b", "c"]);
});

test("cardTitle は名前順、空（孤立）は昇順でも降順でも末尾", () => {
  const rows = [
    { ...row(), id: 1, cardTitle: "b" },
    { ...row(), id: 2, cardTitle: "" },
    { ...row(), id: 3, cardTitle: "a" },
    { ...row(), id: 4, cardTitle: "" },
  ];
  assert.deepEqual(ids(sortReviewRows(rows, "card", "asc")), [3, 1, 2, 4]);
  assert.deepEqual(ids(sortReviewRows(rows, "card", "desc")), [1, 3, 2, 4]);
});

test("col は列順 index で比較、列なし(-1)は両方向で末尾", () => {
  const rows = [
    { ...row(), id: 1, col: "Done", colIndex: 2 },
    { ...row(), id: 2, col: "", colIndex: -1 },
    { ...row(), id: 3, col: "TODO", colIndex: 0 },
    { ...row(), id: 4, col: "DOING", colIndex: 1 },
  ];
  assert.deepEqual(ids(sortReviewRows(rows, "col", "asc")), [3, 4, 1, 2]);
  assert.deepEqual(ids(sortReviewRows(rows, "col", "desc")), [1, 4, 3, 2]);
});

test("verdict は VERDICTS 順、null は両方向で末尾", () => {
  const rows = [
    { ...row(), id: 1, verdict: "abort" },
    { ...row(), id: 2, verdict: null },
    { ...row(), id: 3, verdict: "pass" },
    { ...row(), id: 4, verdict: "final" },
    { ...row(), id: 5, verdict: null },
    { ...row(), id: 6, verdict: "retake" },
  ];
  assert.deepEqual(ids(sortReviewRows(rows, "verdict", "asc")), [3, 6, 4, 1, 2, 5]);
  assert.deepEqual(ids(sortReviewRows(rows, "verdict", "desc")), [1, 4, 6, 3, 2, 5]);
});

test("comment は文字列順、空は両方向で末尾", () => {
  const rows = [
    { ...row(), id: 1, comment: "b" },
    { ...row(), id: 2, comment: "" },
    { ...row(), id: 3, comment: "a" },
  ];
  assert.deepEqual(ids(sortReviewRows(rows, "comment", "asc")), [3, 1, 2]);
  assert.deepEqual(ids(sortReviewRows(rows, "comment", "desc")), [1, 3, 2]);
});

test("updated は updatedAt、無ければ最大版 id で比較", () => {
  const rows = [
    { ...row(), id: 1, updatedAt: "2026-01-03T00:00:00Z", updatedId: 1 },
    { ...row(), id: 2, updatedAt: "2026-01-01T00:00:00Z", updatedId: 9 },
    { ...row(), id: 3, updatedAt: "2026-01-02T00:00:00Z", updatedId: 4 },
  ];
  assert.deepEqual(ids(sortReviewRows(rows, "updated", "asc")), [2, 3, 1]);
  assert.deepEqual(ids(sortReviewRows(rows, "updated", "desc")), [1, 3, 2]);
  const noTs = [
    { ...row(), id: "a", updatedAt: "", updatedId: 10 },
    { ...row(), id: "b", updatedAt: "", updatedId: 2 },
  ];
  assert.deepEqual(ids(sortReviewRows(noTs, "updated", "asc")), ["b", "a"]);
  assert.deepEqual(ids(sortReviewRows(noTs, "updated", "desc")), ["a", "b"]);
});

test("同値は元の順（カード行→孤立行の元順）を保つ", () => {
  const rows = [
    { ...row(), id: "c3", title: "same" },
    { ...row(), id: "c1", title: "same" },
    { ...row(), id: "o9", title: "same" },
  ];
  assert.deepEqual(ids(sortReviewRows(rows, "title", "asc")), ["c3", "c1", "o9"]);
  assert.deepEqual(ids(sortReviewRows(rows, "title", "desc")), ["c3", "c1", "o9"]);
});
