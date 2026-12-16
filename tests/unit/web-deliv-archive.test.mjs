// アーカイブは保存フィールドではなく判定（final/abort）からの派生状態。
// 純関数・フィルタの直交・cheapKeyOf の署名を値で確かめる。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const {
  createStore, reviewCards, verdictOf,
  isArchivedDeliverable, isArchivedCard, archiveShown,
} = await import("../../web/src/store.ts");
const { cheapKeyOf, orphanGroups } = await import("../../web/src/render.ts");

const del = (id, extra = {}) => ({ projectId: "demo", id, title: "d" + id, ref: "r" + id + ".mp4", kind: "file", ...extra });
const card = (id, labels = [], extra = {}) => ({ projectId: "demo", id, columnId: "todo", title: "c" + id, labels, ...extra });
const board = (cards = [], extra = {}) => Object.assign(createStore(), {
  projectId: "demo",
  cards: Object.fromEntries(cards.map(c => ["demo#" + c.id, c])),
}, extra);

test("孤立成果物: 自身の判定 final/abort だけアーカイブ、pass/retake/未判定は通常", () => {
  assert.deepEqual(isArchivedDeliverable(del(1, { meta: { verdict: "final" } }), {}), { archived: true, reason: "final" });
  assert.deepEqual(isArchivedDeliverable(del(1, { meta: { verdict: "abort" } }), {}), { archived: true, reason: "abort" });
  for (const v of ["pass", "retake", undefined]) {
    assert.deepEqual(isArchivedDeliverable(del(1, { meta: v ? { verdict: v } : {} }), {}), { archived: false, reason: null });
  }
  assert.deepEqual(isArchivedDeliverable(del(1), {}), { archived: false, reason: null });
});

test("カード判定の継承: 成果物自身が pass でもカードが final/abort ならアーカイブ、戻せば解除", () => {
  const d = del(1, { cardId: 7, meta: { verdict: "pass" } });
  const cards = { "demo#7": card(7, ["review:qa", "final"]) };
  assert.deepEqual(isArchivedDeliverable(d, cards), { archived: true, reason: "final" });
  assert.deepEqual(isArchivedDeliverable(d, { "demo#7": card(7, ["abort"]) }), { archived: true, reason: "abort" });
  // 判定を戻すと派生状態も自動で解除される（保存の解除処理は無い）
  assert.deepEqual(isArchivedDeliverable(d, { "demo#7": card(7, ["pass"]) }), { archived: false, reason: null });
  assert.deepEqual(isArchivedDeliverable(d, { "demo#7": card(7, ["retake"]) }), { archived: false, reason: null });
  // 紐付け先カードが消えていれば自身の判定だけ
  assert.deepEqual(isArchivedDeliverable(d, {}), { archived: false, reason: null });
  assert.deepEqual(isArchivedDeliverable(del(1, { cardId: 9, meta: { verdict: "final" } }), {}), { archived: true, reason: "final" });
});

test("カードのアーカイブ判定は自身の verdict だけを見る", () => {
  assert.deepEqual(isArchivedCard(card(1, ["review:qa", "final"])), { archived: true, reason: "final" });
  assert.deepEqual(isArchivedCard(card(2, ["abort"])), { archived: true, reason: "abort" });
  assert.deepEqual(isArchivedCard(card(3, ["pass"])), { archived: false, reason: null });
  assert.deepEqual(isArchivedCard(card(4, [])), { archived: false, reason: null });
  assert.equal(archiveShown(false, false), true);
  assert.equal(archiveShown(true, false), false);
  assert.equal(archiveShown(true, true), true);
  assert.equal(archiveShown(false, true), false);
});

test("孤立グループは代表（最新版）の判定でアーカイブを見る", () => {
  const old = del(1, { ref: "clip-v1.mp4", meta: { verdict: "final" } });
  const newest = del(2, { ref: "clip-v2.mp4" });
  const s = board([], { deliverables: [old, newest] });
  assert.equal(orphanGroups(s).length, 1, "旧版だけ final なら最新版は通常表示");
  assert.equal(orphanGroups({ ...s, delivArchiveOnly: false })[0].newest.id, 2);
  assert.equal(orphanGroups({ ...s, delivArchiveOnly: true }).length, 0);
  // 最新版が final ならアーカイブ、オフでは消え、オンでだけ出る
  const newestFinal = del(2, { ref: "clip-v2.mp4", meta: { verdict: "final" } });
  const s2 = board([], { deliverables: [old, newestFinal] });
  assert.equal(orphanGroups(s2).length, 0);
  assert.deepEqual(orphanGroups({ ...s2, delivArchiveOnly: true }).map(g => g.newest.id), [2]);
  // 判定を戻せば通常表示へ復帰
  const back = del(2, { ref: "clip-v2.mp4", meta: { verdict: "pass" } });
  assert.deepEqual(orphanGroups(board([], { deliverables: [old, back] })).map(g => g.newest.id), [2]);
  // 新しい版（未判定）を足すと代表が変わり通常表示に復活する
  const v3 = del(3, { ref: "clip-v3.mp4" });
  assert.deepEqual(orphanGroups(board([], { deliverables: [old, newestFinal, v3], delivArchiveOnly: true })).map(g => g.newest.id), []);
  assert.deepEqual(orphanGroups(board([], { deliverables: [old, newestFinal, v3] })).map(g => g.newest.id), [3]);
});

test("フィルタ直交: オフは除外、オンはアーカイブだけ、判定フィルタ・検索と AND", () => {
  const cards = [
    card(1, ["review:qa", "pass"]),
    card(2, ["review:qa", "final"]),
    card(3, ["review:qa", "abort"]),
    card(4, ["review:qa", "retake"]),
    card(5, ["review:qa"]),
  ];
  const ids = extra => reviewCards(board(cards, extra)).map(c => c.id);
  assert.deepEqual(ids({}), [5, 4, 1], "既定はアーカイブ済みを除外");
  assert.deepEqual(ids({ delivArchiveOnly: true }), [3, 2], "オンはアーカイブ済みだけ");
  assert.deepEqual(ids({ delivVerdict: "judged" }), [4, 1], "判定済 かつ 非アーカイブ");
  assert.deepEqual(ids({ delivVerdict: "judged", delivArchiveOnly: true }), [3, 2], "判定済 かつ アーカイブ");
  assert.deepEqual(ids({ delivVerdict: "unjudged", delivArchiveOnly: true }), [], "未判定 かつ アーカイブは空");
  // 孤立グループでも検索語と AND: 語に合わないアーカイブはオフでもオンでも出ない
  const d = del(1, { title: "採用動画", meta: { verdict: "final" } });
  const os = extra => orphanGroups(board([], { deliverables: [d], ...extra })).length;
  assert.equal(os({ delivArchiveOnly: true, delivQuery: "採用" }), 1);
  assert.equal(os({ delivArchiveOnly: true, delivQuery: "無関係" }), 0);
  assert.equal(os({ delivArchiveOnly: false, delivQuery: "採用" }), 0);
});

test("cheapKeyOf: アーカイブ集合が変わらない判定変更では同じキーのまま", () => {
  const make = (cardLabels, meta) => board([card(1, cardLabels)], {
    deliverables: [del(10, { meta })],
    delivVerdict: "all",
  });
  const key = s => cheapKeyOf(s, reviewCards(s));

  // カード: pass⇄retake でアーカイブ集合は変わらない
  const pass = make(["review:qa", "pass"], { verdict: "pass" });
  const retake = make(["review:qa", "retake"], { verdict: "retake" });
  assert.equal(key(pass), key(retake));
  // 成果物: pass⇄retake でも集合は変わらない
  const dPass = board([], { deliverables: [del(10, { meta: { verdict: "pass" } })] });
  const dRetake = board([], { deliverables: [del(10, { meta: { verdict: "retake" } })] });
  assert.equal(key(dPass), key(dRetake));
  // final への変更では集合が変わり、キーが変わる（行が入れ替わるので再描画）
  const fin = make(["review:qa", "final"], { verdict: "final" });
  assert.notEqual(key(pass), key(fin));
  // カードを変えず成果物だけ final にしても、署名に成果物 id が入るので変わる
  const dPass2 = board([], { deliverables: [del(10, { meta: { verdict: "pass" } })] });
  const dFinal = board([], { deliverables: [del(10, { meta: { verdict: "final" } })] });
  assert.notEqual(key(dPass2), key(dFinal));
  // abort も final と同じくアーカイブ集合に入る（final⇄abort は集合が同じなので同キー）
  const abort = make(["review:qa", "abort"], { verdict: "abort" });
  assert.notEqual(key(pass), key(abort));
  assert.equal(key(fin), key(abort));
  // アーカイブトグルの切替はキーに乗る（表示が入れ替わる）
  const on = { ...pass, delivArchiveOnly: true };
  assert.notEqual(key(pass), key(on));
});
