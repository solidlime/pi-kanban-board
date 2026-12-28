// 注入に出す「最新版成果物」の判定（純関数）: カード紐付けはカード単位、孤立は版グループ単位で id 最大。
import "./_load.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const { latestDeliverables } = await import("../../src/core/deliverable-versions.ts");

const card = (id) => ({ projectId: "p", id, columnId: "todo", title: `c${id}`, handover: "", priority: 0, createdAt: "", updatedAt: "", movedAt: "", version: 0 });
const del = (id, over = {}) => ({ projectId: "p", id, cardId: null, title: `d${id}`, ref: "", kind: "note", createdAt: "", updatedAt: "", ...over });

test("空なら空", () => {
  assert.deepEqual(latestDeliverables([], []), []);
});

test("1件ならそのまま", () => {
  assert.deepEqual(latestDeliverables([], [del(1)]).map((d) => d.id), [1]);
});

test("同じカードに紐付いた版違いは id 最大の 1 件", () => {
  const ds = [del(1, { cardId: 5 }), del(2, { cardId: 5, title: "別タイトル" }), del(3, { cardId: 5 })];
  assert.deepEqual(latestDeliverables([card(5)], ds).map((d) => d.id), [3]);
});

test("カード紐付けは cardId ごとに 1 件（同じタイトルでも別カード）", () => {
  const ds = [del(1, { cardId: 5, title: "doc" }), del(2, { cardId: 6, title: "doc" })];
  assert.deepEqual(latestDeliverables([card(5), card(6)], ds).map((d) => d.id).sort((a, b) => a - b), [1, 2]);
});

test("孤立版は ref の版トークンを落としてグループ化し、最新（id 最大）だけ", () => {
  const ds = [
    del(10, { ref: "/a/b/movie-v1.mp4", title: "映画" }),
    del(11, { ref: "/a/b/movie-v2.mp4", title: "映画" }),
    del(12, { ref: "/a/b/movie_v3.mp4", title: "映画" }),
    del(13, { ref: "/a/b/other-v1.mp4", title: "別" }),
  ];
  assert.deepEqual(latestDeliverables([], ds).map((d) => d.id).sort((a, b) => a - b), [12, 13]);
});

test("孤立版は ref が無ければタイトルでグループ化（拡張子・括弧・空白・大小文字を正規化）", () => {
  const ds = [
    del(20, { title: "Design Doc (old)" }),
    del(21, { title: "design   doc v2" }),
    del(22, { title: "design doc" }),
  ];
  assert.deepEqual(latestDeliverables([], ds).map((d) => d.id), [22]);
});

test("孤立版: 版トークンの重なりや ref パス末尾の basename を見る", () => {
  const ds = [
    del(30, { ref: "/x/y/report.mp4" }),
    del(31, { ref: "/z/report-v1-v2.mp4" }),
  ];
  assert.deepEqual(latestDeliverables([], ds).map((d) => d.id), [31]);
});

