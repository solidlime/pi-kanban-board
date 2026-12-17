// #99/#100: kanban 注入の「⚠ 成果物へのユーザーの反応（未読N）— 作業の前に必ず確認し、対応すること:」を純関数で検証する。
import "./_load.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const { reactionFromEvent, renderReactionLines } = await import("../../src/core/reactions.ts");

function ev(over = {}) {
  return {
    projectId: "p", seq: 1, entityType: "deliverable", entityId: "p#58",
    kind: "deliverable.updated", actor: "ui",
    payload: { id: 58, patches: ["meta"], changes: { verdict: [null, "retake"] } },
    at: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

const titles = new Map([[58, "クリップ動画"], [41, "ログイン画面"]]);
const titleOf = (id) => titles.get(id) ?? "";

test("reactionFromEvent: actor=ui の deliverable.updated だけを反応として拾う", () => {
  assert.ok(reactionFromEvent(ev()));
  assert.equal(reactionFromEvent(ev({ actor: "agent" })), null, "エージェント発は出さない");
  assert.equal(reactionFromEvent(ev({ kind: "deliverable.created" })), null);
  assert.equal(reactionFromEvent(ev({ payload: { id: 58, patches: ["meta"] } })), null, "changes なし");
  assert.equal(reactionFromEvent(ev({ payload: { id: 58, patches: ["meta"], changes: { archived: [false, true] } } })), null, "archived だけ");
});

test("未読0なら行自体を出さない", () => {
  assert.deepEqual(renderReactionLines([], titleOf), []);
});

test("1件 + verdict は日本語ラベル（未判定も含む）", () => {
  assert.equal(
    renderReactionLines([reactionFromEvent(ev())], titleOf).join("\n"),
    "⚠ 成果物へのユーザーの反応（未読1）— 作業の前に必ず確認し、対応すること:\n- #58「クリップ動画」判定: 未判定 → 要修正",
  );
  const passToRetake = reactionFromEvent(ev({ payload: { id: 58, changes: { verdict: ["pass", "retake"] } } }));
  assert.match(renderReactionLines([passToRetake], titleOf)[1], /判定: 通過 → 要修正/);
  const cleared = reactionFromEvent(ev({ payload: { id: 58, changes: { verdict: ["final", null] } } }));
  assert.match(renderReactionLines([cleared], titleOf)[1], /判定: 確定 → 未判定/);
});

test("comment は 60 字で切って … を付ける / 60 字以内はそのまま", () => {
  const long = "あ".repeat(65);
  const r = reactionFromEvent(ev({ payload: { id: 58, changes: { comment: long } } }));
  assert.match(renderReactionLines([r], titleOf)[1], new RegExp(`コメント: 「${"あ".repeat(60)}…」`));
  const short = reactionFromEvent(ev({ payload: { id: 58, changes: { comment: "ここ直して" } } }));
  assert.match(renderReactionLines([short], titleOf)[1], /コメント: 「ここ直して」$/);
});

test("タイトルは 24 字で切る", () => {
  const longTitle = "あ".repeat(30);
  const r = reactionFromEvent(ev());
  assert.match(renderReactionLines([r], (id) => (id === 58 ? longTitle : ""))[1], new RegExp(`#58「${"あ".repeat(24)}…」`));
});

test("同じ成果物への複数反応は 1 行に畳む（判定は最初の from → 最後の to、コメントは最新）", () => {
  const mk = (seq, id, changes) => reactionFromEvent(ev({ seq, payload: { id, changes } }));
  const lines = renderReactionLines([
    mk(1, 58, { verdict: ["pass", "retake"] }),
    mk(2, 58, { comment: "古い" }),
    mk(3, 58, { comment: "ここ直して" }),
    mk(4, 58, { verdict: ["retake", "final"] }),
    mk(5, 41, { verdict: ["pass", "final"] }),
  ], titleOf);
  assert.equal(lines[0], "⚠ 成果物へのユーザーの反応（未読2）— 作業の前に必ず確認し、対応すること:");
  assert.match(lines[1], /#58「クリップ動画」判定: 通過 → 確定 \/ コメント: 「ここ直して」/);
  assert.match(lines[2], /#41「ログイン画面」判定: 通過 → 確定/);
  assert.equal(lines.length, 3);
});

test("畳んで判定が元に戻ったら差し引きゼロとして出さない", () => {
  const mk = (seq, changes) => reactionFromEvent(ev({ seq, payload: { id: 58, changes } }));
  const lines = renderReactionLines([
    mk(1, { verdict: ["pass", "retake"] }),
    mk(2, { verdict: ["retake", "pass"] }),
  ], titleOf);
  assert.deepEqual(lines, []);
});

test("1イベントで verdict と comment の両方なら 1 行にまとめる", () => {
  const r = reactionFromEvent(ev({ payload: { id: 58, changes: { verdict: ["pass", "retake"], comment: "ここ直して" } } }));
  assert.match(renderReactionLines([r], titleOf)[1], /判定: 通過 → 要修正 \/ コメント: 「ここ直して」/);
});

test("最大3件・古い順・超過は「ほかN件（GUIで確認）」", () => {
  const mk = (seq, id, to) => reactionFromEvent(ev({ seq, payload: { id, changes: { verdict: ["pass", to] } } }));
  const items = [mk(1, 58, "retake"), mk(2, 41, "final"), mk(3, 42, "retake"), mk(4, 43, "final"), mk(5, 44, "retake")];
  const lines = renderReactionLines(items, (id) => `成果物${id}`);
  assert.equal(lines[0], "⚠ 成果物へのユーザーの反応（未読5）— 作業の前に必ず確認し、対応すること:");
  assert.equal(lines.length, 5);
  assert.match(lines[1], /#58「成果物58」/);
  assert.match(lines[2], /#41「成果物41」判定: 通過 → 確定/);
  assert.match(lines[3], /#42「成果物42」判定: 通過 → 要修正/);
  assert.equal(lines[4], "ほか2件（GUIで確認）");
});
