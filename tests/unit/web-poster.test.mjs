// #81: 動画ポスターの候補時刻と輝度平均は DOM 無しで決まる純関数。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { posterCandidates, meanLuma } = await import("../../web/src/viewer.ts");

test("候補は dur*0.1 / 0.3 / dur*0.5 / min(dur*0.9, dur-0.05) を昇順に", () => {
  assert.deepEqual(posterCandidates(10), [0.3, 1, 5, 9]);
  assert.deepEqual(posterCandidates(5), [0.3, 0.5, 2.5, 4.5]);
});

test("重複する候補は 1 つに畳む", () => {
  assert.deepEqual(posterCandidates(3), [0.3, 1.5, 2.7]);
});

test("dur が NaN / 不明なら候補を返さない（既存挙動へ）", () => {
  assert.deepEqual(posterCandidates(NaN), []);
  assert.deepEqual(posterCandidates(Infinity), []);
  assert.deepEqual(posterCandidates(0), []);
});

test("平均輝度は (r+g+b)/3 の画素平均", () => {
  assert.equal(meanLuma([0, 0, 0, 255, 255, 255, 255, 255]), 127.5);
  assert.equal(meanLuma([0, 0, 0, 255]), 0);
  assert.equal(meanLuma([30, 60, 90, 255]), 60);
  assert.equal(meanLuma([]), 0);
});
