// WIP is enforced at the DB door (repos.createCard / repos.moveCard), not in the routes, so
// every writer — HTTP, templates, the agent adapter — is held to it. Temp home; ~/.pi/kanban
// is never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import "./_ts-hooks.mjs";

const { executeInit, planInit } = await import("../../src/persistence/init.ts");
const { startServer } = await import("../../src/api/start.ts");

async function boot(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "kb-wip-"));
  const home = path.join(dir, ".pi", "kanban");
  await executeInit(planInit(new Date(), home), { confirmed: true });
  const run = await startServer({ home, port: 0 });
  t.after(() => run.close());
  const base = run.url.replace(/\/$/, "");
  const call = async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), authorization: `Bearer ${run.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = JSON.parse(await res.text());
    return { status: res.status, data: json.data, error: json.error };
  };
  return { call, run };
}

test("a full column refuses a card from a template, not just from POST /api/cards", async (t) => {
  const { call } = await boot(t);
  await call("POST", "/api/projects", { slug: "tpl" });
  await call("PATCH", "/api/columns/tpl/doing", { wipLimit: 1 });

  const tpl = await call("POST", "/api/templates", { project: "tpl", name: "from tpl", title: "from tpl", columnId: "doing" });
  assert.equal(tpl.status, 201, JSON.stringify(tpl.error));

  const first = await call("POST", `/api/templates/tpl/${tpl.data.template.id}`);
  assert.equal(first.status, 201, "the first one fits the limit");
  assert.equal(first.data.card.columnId, "doing");

  const second = await call("POST", `/api/templates/tpl/${tpl.data.template.id}`);
  assert.equal(second.status, 409, "the second must hit the same WIP door");
  assert.equal(second.error.code, "WIP_LIMIT");
});

test("moving a card onto the column it already occupies is not a conflict", async (t) => {
  const { call } = await boot(t);
  await call("POST", "/api/projects", { slug: "noop" });
  const card = (await call("POST", "/api/cards", { project: "noop", title: "stay" })).data.card;

  const same = await call("POST", `/api/cards/noop/${card.id}/move`, { columnId: "todo", version: card.version });
  assert.equal(same.status, 200);
  assert.equal(same.data.card.version, card.version, "a no-op move must not bump the version");
  assert.equal(same.data.card.movedAt, card.movedAt, "and must not rewrite movedAt");

  // The stale version from the drag that started before is still valid, so the real move lands.
  const real = await call("POST", `/api/cards/noop/${card.id}/move`, { columnId: "doing", version: card.version });
  assert.equal(real.status, 200);
  assert.equal(real.data.card.columnId, "doing");
  assert.equal(real.data.card.version, card.version + 1);
});

test("a full column still refuses an ordinary create", async (t) => {
  const { call } = await boot(t);
  await call("POST", "/api/projects", { slug: "plain" });
  await call("PATCH", "/api/columns/plain/doing", { wipLimit: 0 });
  const res = await call("POST", "/api/cards", { project: "plain", title: "nope", columnId: "doing" });
  assert.equal(res.status, 409);
  assert.equal(res.error.code, "WIP_LIMIT");
});


test("WIP cap is per session bucket: different sessionId fits, same one is refused, null shares a bucket", async (t) => {
  const { call, run } = await boot(t);
  await call("POST", "/api/projects", { slug: "sb" });
  await call("PATCH", "/api/columns/sb/doing", { wipLimit: 1 });
  const R = await import("../../src/persistence/repos.ts");
  const codeOf = (fn) => { try { fn(); return null; } catch (err) { return err.code ?? String(err); } };

  const a1 = R.createCard(run.db, { projectId: "sb", columnId: "doing", title: "a1", sessionId: "sa" });
  const b1 = R.createCard(run.db, { projectId: "sb", columnId: "doing", title: "b1", sessionId: "sb" });
  assert.equal(a1.columnId, "doing");
  assert.equal(b1.columnId, "doing", "another session has its own slot");
  assert.equal(codeOf(() => R.createCard(run.db, { projectId: "sb", columnId: "doing", title: "a2", sessionId: "sa" })), "WIP_LIMIT");

  const todoA = R.createCard(run.db, { projectId: "sb", columnId: "todo", title: "move-a", sessionId: "sa" });
  assert.equal(codeOf(() => R.moveCard(run.db, "sb", todoA.id, "doing")), "WIP_LIMIT", "moveCard uses the card's bucket");
  const todoC = R.createCard(run.db, { projectId: "sb", columnId: "todo", title: "move-c", sessionId: "sc" });
  assert.equal(R.moveCard(run.db, "sb", todoC.id, "doing").columnId, "doing");

  R.createCard(run.db, { projectId: "sb", columnId: "doing", title: "loose1", sessionId: null });
  assert.equal(codeOf(() => R.createCard(run.db, { projectId: "sb", columnId: "doing", title: "loose2", sessionId: null })), "WIP_LIMIT");
});
