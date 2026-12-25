// #99/#100: 注入の反応表示と既読水位（配信では進まない / deliverable ツール呼び出しで進む /
// 処理中・削除済みは未読から外す / 行は末尾）。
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
const HEAD = "⚠ 成果物へのユーザーの反応（未読";

let db;

async function setup() {
  const rt = await A.kanbanRuntime();
  db = rt.db;
  assert.ok(db);
  R.createProject(db, { slug, name: slug });
}

function newDeliverable(title) {
  const c = R.createCard(db, { projectId: slug, columnId: "todo", title: "card" });
  return R.createDeliverable(db, { projectId: slug, title, cardId: c.id });
}

async function consumeUnread() {
  await A.executeDeliverable({ action: "list" }, { cwd, actor: "agent" });
}

function react(id, meta) {
  return R.updateDeliverable(db, slug, id, { meta }, "ui");
}

function seenValue() {
  return P.one(db, "SELECT v FROM kv_meta WHERE k = ?", seenKey)?.v;
}

function maxSeq() {
  return String(P.one(db, "SELECT MAX(seq) AS m FROM timeline_event WHERE project_id = ?", slug).m);
}

after(async () => {
  await A.closeRuntime();
  await rm(root, { recursive: true, force: true });
});

await setup();

test("初回は既存反応を既読にし、何も出さない", async () => {
  const d = newDeliverable("クリップ動画");
  react(d.id, { verdict: "retake", userComment: "既存反応" });
  const first = await A.refreshInjection(cwd);
  assert.ok(first !== null);
  assert.ok(!first.includes(HEAD), "初回は既存イベントで溢れさせない");
  assert.equal(seenValue(), maxSeq());
});

test("注入配信だけでは既読が進まず、同じ未読が毎回出る", async () => {
  const d = newDeliverable("ログイン画面");
  react(d.id, { verdict: "pass", userComment: "直った" });
  for (let i = 0; i < 2; i++) {
    const out = await A.refreshInjection(cwd);
    assert.ok(out.includes(`${HEAD}1）— 返信前に必ず確認、要修正・中止は直して報告:`));
    assert.match(out, /- #\d+「ログイン画面」判定: 通過 \/ コメント: 「直った」/);
  }
  assert.notEqual(seenValue(), maxSeq(), "配信だけでは既読が進まない");
});

test("反応行は GUI 行の後（注入の末尾）に出る", async () => {
  const out = await A.refreshInjection(cwd);
  const lines = out.split("\n");
  const gui = lines.findIndex((l) => l.startsWith("GUI:"));
  const warn = lines.findIndex((l) => l.startsWith(HEAD));
  assert.ok(gui >= 0 && warn > gui, "反応行は GUI 行の後");
  assert.equal(warn, lines.length - 2, "見出しは末尾の反応ブロックの先頭");
});

test("deliverable ツール呼び出しで既読が進み、次の注入で消える", async () => {
  const res = await A.executeDeliverable({ action: "list" }, { cwd, actor: "agent" });
  assert.equal(res.ok, true);
  assert.equal(seenValue(), maxSeq());
  const after = await A.refreshInjection(cwd);
  assert.ok(!after.includes(HEAD), "既読で消える");
});

test("エージェントが同じ成果物を更新したら処理中として未読から外れる", async () => {
  await consumeUnread();
  const a = newDeliverable("更新される成果物");
  const b = newDeliverable("残る成果物");
  react(a.id, { verdict: "retake" });
  react(b.id, { verdict: "retake" });
  R.updateDeliverable(db, slug, a.id, { title: "直した" }, "agent");
  const out = await A.refreshInjection(cwd);
  assert.match(out, new RegExp(`${HEAD}1）`), "未読数は残る1件だけ");
  assert.ok(!out.includes("更新される成果物"), "処理中は表示しない");
  assert.match(out, /残る成果物/);
});

test("削除済み成果物の反応は未読から外れる", async () => {
  await consumeUnread();
  const d = newDeliverable("消える成果物");
  const e = newDeliverable("残る成果物2");
  react(d.id, { verdict: "final" });
  react(e.id, { verdict: "final" });
  R.deleteDeliverable(db, slug, d.id, "ui");
  const out = await A.refreshInjection(cwd);
  assert.ok(!out.includes("消える成果物"), "削除済みは表示しない");
  assert.match(out, new RegExp(`${HEAD}1）`), "残りの未読は1件のまま");
  assert.match(out, /残る成果物2/);
});

// 既読0件のときは行なし（既読を進めて空にする）
test("未読0件なら反応行なし", async () => {
  await consumeUnread();
  const out = await A.refreshInjection(cwd);
  assert.ok(!out.includes(HEAD));
});

test("失敗した呼び出しでは既読が進まない", async () => {
  await consumeUnread();
  const d = newDeliverable("失敗しても残る成果物");
  react(d.id, { verdict: "pass" });
  const before = seenValue();
  const bad = await A.executeDeliverable({ action: "edit" }, { cwd, actor: "agent" });
  assert.equal(bad.ok, false);
  assert.equal(seenValue(), before, "失敗では既読が進まない");
  const out = await A.refreshInjection(cwd);
  assert.match(out, new RegExp(`${HEAD}1）`));
});

test("deliverable list の行にコメントが出る", async () => {
  await consumeUnread();
  const d = newDeliverable("コメント付き");
  react(d.id, { verdict: "retake", userComment: "ここ直して" });
  const res = await A.executeDeliverable({ action: "list" }, { cwd, actor: "agent" });
  assert.equal(res.ok, true);
  assert.match(res.text, /comment:「ここ直して」/);
});
