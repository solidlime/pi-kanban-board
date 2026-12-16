// アーカイブは成果物の明示フラグ meta.archived（判定からは派生しない）。
// 純関数・フィルタの直交・cheapKeyOf の署名を値で確かめる（#85）。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const {
  createStore, reviewCards, verdictOf,
  isArchivedDeliverable, archiveShown,
} = await import("../../web/src/store.ts");
const { cheapKeyOf, orphanGroups } = await import("../../web/src/render.ts");

const del = (id, extra = {}) => ({ projectId: "demo", id, title: "d" + id, ref: "r" + id + ".mp4", kind: "file", ...extra });
const card = (id, labels = [], extra = {}) => ({ projectId: "demo", id, columnId: "todo", title: "c" + id, labels, ...extra });
const board = (cards = [], extra = {}) => Object.assign(createStore(), {
  projectId: "demo",
  cards: Object.fromEntries(cards.map(c => ["demo#" + c.id, c])),
}, extra);

test("明示フラグ: meta.archived === true のときだけアーカイブ、false/欠落は通常", () => {
  assert.equal(isArchivedDeliverable(del(1, { meta: { archived: true } })), true);
  assert.equal(isArchivedDeliverable(del(1, { meta: { archived: false } })), false);
  assert.equal(isArchivedDeliverable(del(1, { meta: {} })), false);
  assert.equal(isArchivedDeliverable(del(1)), false);
  assert.equal(createStore().delivArchiveOnly, false);
});

test("判定はアーカイブに影響しない: final/abort/pass/retake/未判定はすべて通常", () => {
  for (const v of ["final", "abort", "pass", "retake", undefined]) {
    const d = del(1, { meta: v ? { verdict: v } : {} });
    assert.equal(isArchivedDeliverable(d), false, String(v));
  }
  // カード判定が final/abort でも、成果物自身が archived でなければアーカイブしない
  const d = del(1, { cardId: 7, meta: { verdict: "pass" } });
  const cards = { "demo#7": card(7, ["review:qa", "final"]) };
  assert.equal(isArchivedDeliverable(d, cards), false);
  assert.equal(isArchivedDeliverable(del(1, { cardId: 7, meta: { archived: true } }), cards), true);
  // 判定を戻しても明示フラグは変わらない
  assert.equal(isArchivedDeliverable(del(1, { meta: { verdict: "final" } })), false);
  assert.equal(isArchivedDeliverable(del(1, { meta: { verdict: "pass", archived: true } })), true);
});

test("archiveShown: オフは通常だけ、オンはアーカイブだけ", () => {
  assert.equal(archiveShown(false, false), true);
  assert.equal(archiveShown(true, false), false);
  assert.equal(archiveShown(true, true), true);
  assert.equal(archiveShown(false, true), false);
});

test("孤立グループは代表（最新版）の明示フラグでアーカイブを見る", () => {
  const old = del(1, { ref: "clip-v1.mp4", meta: { archived: true } });
  const newest = del(2, { ref: "clip-v2.mp4", meta: {} });
  const s = board([], { deliverables: [old, newest] });
  assert.deepEqual(orphanGroups(s).map(g => g.newest.id), [2], "旧版だけアーカイブなら最新版は通常表示");
  assert.deepEqual(orphanGroups({ ...s, delivArchiveOnly: true }).map(g => g.newest.id), []);

  const newestArchived = del(2, { ref: "clip-v2.mp4", meta: { archived: true } });
  const s2 = board([], { deliverables: [old, newestArchived] });
  assert.equal(orphanGroups(s2).length, 0, "オフでは除外");
  assert.deepEqual(orphanGroups({ ...s2, delivArchiveOnly: true }).map(g => g.newest.id), [2], "オンでだけ出る");

  // false に戻せば通常表示へ復帰
  const back = del(2, { ref: "clip-v2.mp4", meta: { archived: false } });
  assert.deepEqual(orphanGroups(board([], { deliverables: [old, back] })).map(g => g.newest.id), [2]);

  // 新しい版（フラグ無し）を足すと代表が変わり通常表示に復活する
  const v3 = del(3, { ref: "clip-v3.mp4", meta: {} });
  assert.deepEqual(orphanGroups(board([], { deliverables: [old, newestArchived, v3], delivArchiveOnly: true })).map(g => g.newest.id), []);
  assert.deepEqual(orphanGroups(board([], { deliverables: [old, newestArchived, v3] })).map(g => g.newest.id), [3]);
});

test("フィルタ直交: オフは除外、オンはアーカイブだけ、判定フィルタ・検索と AND", () => {
  const archivedJudged = del(1, { title: "採用動画", ref: "a.mp4", meta: { archived: true, verdict: "pass" } });
  const archivedUnjudged = del(2, { title: "別の動画", ref: "b.mp4", meta: { archived: true } });
  const normal = del(3, { title: "採用資料", ref: "c.mp4", meta: { verdict: "pass" } });
  const ids = extra => orphanGroups(board([], { deliverables: [archivedJudged, archivedUnjudged, normal], ...extra })).map(g => g.newest.id);

  assert.deepEqual(ids({ delivArchiveOnly: false }).sort(), [3], "既定は非アーカイブのみ表示");
  assert.deepEqual(ids({ delivArchiveOnly: true }).sort(), [1, 2], "オンはアーカイブ済みだけ");
  assert.deepEqual(ids({ delivVerdict: "judged" }), [3], "判定済 かつ 非アーカイブ");
  assert.deepEqual(ids({ delivVerdict: "judged", delivArchiveOnly: true }), [1], "判定済 かつ アーカイブ");
  assert.deepEqual(ids({ delivVerdict: "unjudged", delivArchiveOnly: true }), [2], "未判定 かつ アーカイブ");
  // 検索語と AND: 語に合わないアーカイブはオンでも出ない
  assert.deepEqual(ids({ delivArchiveOnly: true, delivQuery: "採用" }), [1]);
  assert.deepEqual(ids({ delivArchiveOnly: true, delivQuery: "無関係" }), []);
  assert.deepEqual(ids({ delivArchiveOnly: false, delivQuery: "採用" }), [3]);
});

test("reviewCards: カード判定は古い派生アーカイブとして除外されない", () => {
  const cards = [card(1, ["review:qa", "final"]), card(2, ["review:qa", "pass"]), card(3, ["review:qa"])];
  assert.equal(verdictOf(cards[0]), "final");
  assert.deepEqual(reviewCards(board(cards)).map(c => c.id), [3, 2, 1]);
});

test("cheapKeyOf: 明示アーカイブの変化でキーが変わり、判定変更では変わらない", () => {
  const make = (meta, extra = {}) => board([], {
    deliverables: [del(10, { meta })],
    delivVerdict: "all",
    ...extra,
  });
  const key = s => cheapKeyOf(s, reviewCards(s));

  const normal = make({ verdict: "pass" });
  assert.equal(key(make({ verdict: "retake" })), key(normal), "pass⇄retake は同じ");
  assert.equal(key(make({ verdict: "final" })), key(normal), "final でも明示フラグが無ければ同じ（判定は無関係）");
  assert.equal(key(make({ verdict: "abort" })), key(normal), "abort でも同じ");
  assert.notEqual(key(make({ archived: true })), key(normal), "meta.archived の変化でキーが変わる（行が入れ替わる）");
  assert.equal(key(make({ archived: true, verdict: "final" })), key(make({ archived: true, verdict: "pass" })),
    "アーカイブ済みのまま判定を変えても署名は同じ");
  // アーカイブトグルの切替はキーに乗る
  assert.notEqual(key(normal), key(make({ verdict: "pass" }, { delivArchiveOnly: true })));
  // カード判定を final に変えてもキーは変わらない
  const c1 = board([card(1, ["review:qa", "pass"])]);
  const c2 = board([card(1, ["review:qa", "final"])]);
  assert.equal(key(c1), key(c2));
});
