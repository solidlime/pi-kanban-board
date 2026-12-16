// #99: 注入の反応表示と既読水位（配信で進む / refresh 温めでは進まない / 初回は既存既読）。
import "./_ts-hooks.mjs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const { executeInit, planInit } = await import("../../src/persistence/init.ts");
const P = await import("../../src/persistence/index.ts");

const root = await mkdtemp(path.join(tmpdir(), "kb-reaction-inject-"));
const home = path.join(root, ".pi", "kanban");
await executeInit(planInit(new Date(), home), { confirmed: true });
process.env.KANBAN_HOME = home;
process.env.KANBAN_PORT = String(await new Promise((resolve) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
}));

const A = await import("../../src/agent/adapter.ts");
const R = await import("../../src/persistence/repos.ts");

const cwd = path.join(root, "demo-repo");
await mkdir(cwd, { recursive: true });
const slug = A.projectSlugOf(cwd);
const seenKey = `kanban.reactionSeen.${slug}`;

after(async () => {
  await A.closeRuntime();
  await rm(root, { recursive: true, force: true });
});

test("初回は既存反応を既読にし、配信で進み、refresh 温めでは進まない", async () => {
  const rt = await A.kanbanRuntime();
  const db = rt.db;
  assert.ok(db);
  R.createProject(db, { slug, name: slug });
  const card = R.createCard(db, { projectId: slug, columnId: "todo", title: "card" });
  const d = R.createDeliverable(db, { projectId: slug, title: "クリップ動画", cardId: card.id });
  R.updateDeliverable(db, slug, d.id, { meta: { verdict: "retake", comment: "既存反応" } }, "ui");

  const first = await A.refreshInjection(cwd);
  assert.ok(first !== null);
  assert.ok(!first.includes("⚠ 成果物へのユーザーの反応"), "初回は既存イベントで溢れさせない");
  assert.equal(P.one(db, "SELECT v FROM kv_meta WHERE k = ?", seenKey)?.v, String(P.one(db, "SELECT MAX(seq) AS m FROM timeline_event WHERE project_id = ?", slug).m));

  R.updateDeliverable(db, slug, d.id, { meta: { verdict: "pass", comment: "直った" } }, "ui");
  const warm = await A.refreshInjection(cwd);
  assert.match(warm, /⚠ 成果物へのユーザーの反応（未読1）:/);
  assert.match(warm, /- #\d+「クリップ動画」判定: 要修正 → 通過 \/ コメント: 「直った」/);

  const warmAgain = await A.refreshInjection(cwd);
  assert.match(warmAgain, /⚠ 成果物へのユーザーの反応（未読1）:/, "温めだけでは既読が進まない");

  const delivered = await A.refreshInjection(cwd, { markReactionsSeen: true });
  assert.match(delivered, /⚠ 成果物へのユーザーの反応（未読1）:/);

  const afterDeliver = await A.refreshInjection(cwd);
  assert.ok(!afterDeliver.includes("⚠ 成果物へのユーザーの反応"), "配信後は既読で消える");
});
