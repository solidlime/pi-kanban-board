// 成果物検索の当たり判定は store の純関数: 番号 / タイトル / ファイル名 / 種別 / 紐付け先カード名 /
// コメント / 判定（コード・表示語）。
// 正規化（trim + lowercase）もここで済ませ、呼び出し側は空かどうかを気にしなくてよい。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { delivMatches } = await import("../../web/src/store.ts");

const d = (extra = {}) => ({
  projectId: "demo", id: 7, title: "設計メモ", ref: "docs/Design/v2.pdf", kind: "file",
  createdAt: "2024-05-06T07:08:09Z", updatedAt: "2024-05-06T07:08:09Z", ...extra,
});

test("空の検索語は常に当たる", () => {
  assert.equal(delivMatches(d(), null, ""), true);
  assert.equal(delivMatches(d(), "なんでも", "   "), true);
});

test("番号は数字の部分一致でも #id でも当たる", () => {
  assert.equal(delivMatches(d(), null, "7"), true);
  assert.equal(delivMatches(d(), null, "#7"), true);
  assert.equal(delivMatches(d({ id: 17 }), null, "7"), true, "数字の部分一致");
  assert.equal(delivMatches(d({ id: 17 }), null, "#7"), false, "#id はその番号にだけ当たる");
  assert.equal(delivMatches(d({ id: 17 }), null, "#1"), false, "#id は部分一致しない");
  assert.equal(delivMatches(d({ id: 17 }), null, "#17"), true);
  assert.equal(delivMatches(d(), null, "8"), false);
});

test("タイトル・フルパス・basename・種別は大小無視の部分一致", () => {
  assert.equal(delivMatches(d(), null, "設計"), true);
  assert.equal(delivMatches(d(), null, "DESIGN"), true, "ref もタイトルも大小を無視する");
  assert.equal(delivMatches(d(), null, "docs/design"), true, "フルパスでも当たる");
  assert.equal(delivMatches(d(), null, "v2.pdf"), true, "basename でも当たる");
  assert.equal(delivMatches(d({ kind: "image" }), null, "image"), true, "種別でも当たる");
});

test("紐付け先カードのタイトルでも当たる", () => {
  assert.equal(delivMatches(d(), "ログイン画面の実装", "ログイン"), true);
  assert.equal(delivMatches(d(), null, "ログイン"), false, "カード名が無ければ当たらない");
  assert.equal(delivMatches(d(), "ログイン", "ログイン"), true);
});

test("前後の空白は落として比べる", () => {
  assert.equal(delivMatches(d(), null, "  設計  "), true);
});

test("meta.userComment でも当たる（大小無視）", () => {
  assert.equal(delivMatches(d({ meta: { userComment: "配色をもう少し明るく" } }), null, "明るく"), true);
  assert.equal(delivMatches(d({ meta: { userComment: "Bright background" } }), null, "BRIGHT"), true);
  assert.equal(delivMatches(d(), null, "明るく"), false);
});

test("meta.verdict は表示語でもコードでも当たり、未判定は当たらない", () => {
  assert.equal(delivMatches(d({ meta: { verdict: "retake" } }), null, "要修正"), true);
  assert.equal(delivMatches(d({ meta: { verdict: "retake" } }), null, "retake"), true);
  assert.equal(delivMatches(d({ meta: { verdict: "retake" } }), null, "通過"), false);
  assert.equal(delivMatches(d({ meta: {} }), null, "未判定"), false, "未判定で全件当たらない");
  assert.equal(delivMatches(d(), null, "未判定"), false);
});
