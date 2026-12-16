// 判定（verdict）の保存値は pass / retake / final / spin / abort の 5 つ。表示は 通過 / 要修正 / 確定 / 別カード / 中止。
// 旧 'hold'（保留）は新 3 語に後継が無い（確定は「完成」で別物）ので、読み込み時に落として
// 未判定へ戻す。行そのものは書き換えない。
import "./_load.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const { VERDICTS, isVerdict, isDroppedVerdict, normalizeVerdictMeta } = await import("../../src/core/verdict.ts");

test("判定の保存値は pass / retake / final / spin / abort の 5 つだけ", () => {
  assert.deepEqual([...VERDICTS], ["pass", "retake", "final", "spin", "abort"]);
  assert.equal(isVerdict("spin"), true, "別カード(spin) は現行の値");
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

test("verdictOfLabels: ラベルから判定を読む（優先順位 pass > retake > final > spin > abort）", async () => {
  const { verdictOfLabels } = await import("../../src/core/verdict.ts");
  assert.equal(verdictOfLabels(["pass"]), "pass");
  assert.equal(verdictOfLabels(["review:qa", "retake"]), "retake");
  assert.equal(verdictOfLabels(["abort", "final"]), "final", "final は abort より優先");
  assert.equal(verdictOfLabels(["spin"]), "spin");
  assert.equal(verdictOfLabels(["abort", "spin"]), "spin", "spin は abort より優先");
  assert.equal(verdictOfLabels(["spin", "final"]), "final", "final は spin より優先");
  assert.equal(verdictOfLabels(["abort", "retake", "pass"]), "pass");
  assert.equal(verdictOfLabels([]), null);
  assert.equal(verdictOfLabels(null), null);
  assert.equal(verdictOfLabels(undefined), null);
  assert.equal(verdictOfLabels(["review:qa", "hold"]), null);
});

test("metaVerdict: isVerdict な meta.verdict だけを返す", async () => {
  const { metaVerdict } = await import("../../src/core/verdict.ts");
  assert.equal(metaVerdict({ verdict: "abort" }), "abort");
  assert.equal(metaVerdict({ verdict: "pass" }), "pass");
  assert.equal(metaVerdict({ verdict: "hold" }), null);
  assert.equal(metaVerdict({ verdict: null }), null);
  assert.equal(metaVerdict({}), null);
  assert.equal(metaVerdict(undefined), null);
});

test("applyAbortArchive: 中止で archived=true、中止解除で archived===true だけ false に戻す", async () => {
  const { applyAbortArchive } = await import("../../src/core/verdict.ts");

  const aborted = applyAbortArchive(null, "abort", { verdict: "abort" });
  assert.deepEqual(aborted, { verdict: "abort", archived: true });

  const restored = applyAbortArchive("abort", "pass", { verdict: "pass", archived: true });
  assert.deepEqual(restored, { verdict: "pass", archived: false });

  const toNull = applyAbortArchive("abort", null, { archived: true });
  assert.deepEqual(toNull, { archived: false });

  // 判定が変わらない書き込みでは archived に触らない（手動で戻した false を再強制しない）
  const same = { verdict: "abort", archived: false };
  assert.strictEqual(applyAbortArchive("abort", "abort", same), same);
  const sameManual = { verdict: "abort", archived: false };
  assert.deepEqual(applyAbortArchive("abort", "abort", sameManual), { verdict: "abort", archived: false });

  // 中止解除でも archived が true でなければ触らない
  const notArchived = { verdict: "pass" };
  assert.deepEqual(applyAbortArchive("abort", "pass", notArchived), { verdict: "pass" });

  // 入力を破壊しない
  const input = { verdict: "abort" };
  applyAbortArchive(null, "abort", input);
  assert.deepEqual(input, { verdict: "abort" });
});

test("replaceLabelsVerdict: 既存の verdict ラベルを全部外し、next を末尾に足す", async () => {
  const { replaceLabelsVerdict } = await import("../../src/core/verdict.ts");
  assert.deepEqual(replaceLabelsVerdict([], "pass"), ["pass"]);
  assert.deepEqual(replaceLabelsVerdict(["review:qa", "retake"], "final"), ["review:qa", "final"]);
  assert.deepEqual(replaceLabelsVerdict(["pass", "review:qa", "retake"], "spin"), ["review:qa", "spin"], "非 verdict の順序を保つ");
  assert.deepEqual(replaceLabelsVerdict(["review:qa", "pass", "retake"], null), ["review:qa"], "null で全 verdict を外す");
  assert.deepEqual(replaceLabelsVerdict(["pass", "abort"], "abort"), ["abort"], "重複も 1 個に");
  const input = ["review:qa", "pass"];
  replaceLabelsVerdict(input, "final");
  assert.deepEqual(input, ["review:qa", "pass"], "入力を破壊しない");
});

test("withMetaVerdict: コピーを返し、null で verdict を消し、他キーは保持する", async () => {
  const { withMetaVerdict } = await import("../../src/core/verdict.ts");
  const input = { verdict: "pass", comment: "keep", archived: true };
  const next = withMetaVerdict(input, "abort");
  assert.deepEqual(next, { verdict: "abort", comment: "keep", archived: true });
  assert.deepEqual(input, { verdict: "pass", comment: "keep", archived: true }, "入力を破壊しない");
  assert.deepEqual(withMetaVerdict(input, null), { comment: "keep", archived: true }, "null で verdict キーを削除");
  assert.deepEqual(withMetaVerdict({}, null), {}, "verdict が無ければ空のまま");
  const cleared = withMetaVerdict({ verdict: null, note: "x" }, null);
  assert.equal("verdict" in cleared, false, "null 値の verdict キーも消す");
});
