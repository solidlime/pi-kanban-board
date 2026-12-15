// 判定（verdict）の保存値は pass / retake / final / abort の 4 つ。表示は 通過 / 要修正 / 確定 / 中止。
// 旧 'hold'（保留）は新 3 語に後継が無い（確定は「完成」で別物）ので、読み込み時に落として
// 未判定へ戻す。行そのものは書き換えない。
import "./_load.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const { VERDICTS, isVerdict, isDroppedVerdict, normalizeVerdictMeta } = await import("../../src/core/verdict.ts");

test("判定の保存値は pass / retake / final / abort の 4 つだけ", () => {
  assert.deepEqual([...VERDICTS], ["pass", "retake", "final", "abort"]);
  assert.equal(isVerdict("pass"), true);
  assert.equal(isVerdict("final"), true);
  assert.equal(isVerdict("abort"), true, "中止 は現行の値");
  assert.equal(isVerdict("hold"), false, "旧「保留」は現行の値ではない");
  assert.equal(isVerdict("maybenot"), false);
  assert.equal(isVerdict(null), false, "null は解除であって判定ではない");
});

test("読み込みの正規化: 旧 hold（保留）は未判定に戻し、他のキーは触らない", () => {
  assert.deepEqual(normalizeVerdictMeta({ verdict: "pass", note: "keep" }), { verdict: "pass", note: "keep" });
  assert.deepEqual(normalizeVerdictMeta({ verdict: "hold" }), {}, "旧 保留 は落とす（= 未判定）");
  assert.deepEqual(normalizeVerdictMeta({ verdict: "maybenot" }), {}, "未知の値も落とす");
  assert.deepEqual(normalizeVerdictMeta({ verdict: "abort" }), { verdict: "abort" }, "中止 は現行の値として残す");
  assert.deepEqual(normalizeVerdictMeta({ verdict: null }), { verdict: null }, "null は解除として残す");
  assert.deepEqual(normalizeVerdictMeta({}), {}, "verdict が無ければ何もしない");
});

test("カードのラベルから落とすのは旧判定ラベルだけ", () => {
  assert.equal(isDroppedVerdict("hold"), true);
  assert.equal(isDroppedVerdict("pass"), false, "現行の値はラベルとして残す");
  assert.equal(isDroppedVerdict("abort"), false, "中止 も現行の値なので落とさない");
  assert.equal(isDroppedVerdict("review:qa"), false, "判定でないラベルは触らない");
});
