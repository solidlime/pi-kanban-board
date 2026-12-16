// #81: 全体タブの停滞バッジは movedAt（無ければ createdAt）と 2 日境界だけで決まる純関数。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { staleDays } = await import("../../web/src/store.ts");

const NOW = Date.parse("2026-11-17T12:00:00Z");
const ago = days => new Date(NOW - days * 86_400_000).toISOString();

 test("2日ちょうどで経過日数（floor）を返す", () => {
  assert.equal(staleDays({ movedAt: ago(2), createdAt: ago(99) }, NOW), 2);
  assert.equal(staleDays({ movedAt: ago(2.99), createdAt: ago(99) }, NOW), 2);
});

test("2日未満は 0（バッジを出さない）", () => {
  assert.equal(staleDays({ movedAt: ago(1.99), createdAt: ago(99) }, NOW), 0);
  assert.equal(staleDays({ movedAt: ago(0), createdAt: ago(99) }, NOW), 0);
});

test("movedAt が無ければ createdAt にフォールバックする", () => {
  assert.equal(staleDays({ movedAt: "", createdAt: ago(3) }, NOW), 3);
  assert.equal(staleDays({ movedAt: ago(1), createdAt: ago(9) }, NOW), 0, "movedAt があれば createdAt は見ない");
});

test("読めない日時は停滞にしない", () => {
  assert.equal(staleDays({ movedAt: "nope", createdAt: ago(9) }, NOW), 0);
  assert.equal(staleDays({ movedAt: "", createdAt: "nope" }, NOW), 0);
});
