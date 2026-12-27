// カード検索の当たり判定は store の純関数: 番号（数字の部分一致と #id の厳密一致）/
// タイトル / 本文 / 担当 / ラベル / sessionId / commit / 判定表示語の大小無視部分一致。
// 保存ビューの focus と成果物タブの行検索で共用。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { cardMatches } = await import("../../web/src/store.ts");

const c = (extra = {}) => ({
  projectId: "demo", id: 17, title: "設計メモ", body: "本文の説明", owner: "alice",
  labels: ["review:qa"], columnId: "todo", priority: 0, version: 1,
  createdAt: "2024-05-06T07:08:09Z", updatedAt: "2024-05-06T07:08:09Z", ...extra,
});

test("空の検索語は常に当たる", () => {
  assert.equal(cardMatches(c(), ""), true);
  assert.equal(cardMatches(c(), "   "), true);
});

test("#id はその番号にだけ当たり、数字は部分一致する", () => {
  assert.equal(cardMatches(c(), "#17"), true);
  assert.equal(cardMatches(c(), "#1"), false, "#id は部分一致しない");
  assert.equal(cardMatches(c(), "#7"), false);
  assert.equal(cardMatches(c(), "7"), true, "数字の部分一致");
  assert.equal(cardMatches(c(), "17"), true);
  assert.equal(cardMatches(c(), "8"), false);
});

test("タイトル・本文・担当・ラベルは大小無視の部分一致", () => {
  assert.equal(cardMatches(c(), "設計"), true);
  assert.equal(cardMatches(c(), "本文"), true);
  assert.equal(cardMatches(c(), "ALICE"), true);
  assert.equal(cardMatches(c(), "REVIEW:QA"), true);
  assert.equal(cardMatches(c(), "存在しない"), false);
});

test("前後の空白は落として比べる", () => {
  assert.equal(cardMatches(c(), "  設計  "), true);
});

test("sessionId / commit でも当たる", () => {
  assert.equal(cardMatches(c({ sessionId: "sess-abc123" }), "SESS-ABC"), true);
  assert.equal(cardMatches(c({ commit: "deadbeef" }), "DEAD"), true);
  assert.equal(cardMatches(c(), "sess-abc"), false, "未設定なら当たらない");
});

test("判定ラベルは日本語表示語でも当たり、別の判定には当たらない", () => {
  assert.equal(cardMatches(c({ labels: ["review:qa", "retake"] }), "要修正"), true);
  assert.equal(cardMatches(c({ labels: ["review:qa", "retake"] }), "通過"), false);
  assert.equal(cardMatches(c({ labels: ["review:qa"] }), "未判定"), false, "判定なしは表示語にしない");
});
