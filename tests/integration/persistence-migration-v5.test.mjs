// v5 adds card.handover without touching existing rows; older rows read back as ''.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./_ts-hooks.mjs";

const P = await import("../../src/persistence/index.ts");

test("migration 5: existing cards gain handover defaulting to empty string", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kbv2-mig5-"));
  const db = P.openDb(join(dir, "state.sqlite"));
  t.after(() => {
    P.closeDb(db);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  P.migrate(db, 4);
  const project = P.createProject(db, { slug: "legacy-ho" });
  P.run(db, "INSERT INTO card (project_id, id, column_id, title, body, priority, labels_json, created_at, updated_at, moved_at, version) VALUES (?, 1, ?, ?, '', 0, '[]', ?, ?, ?, 1)", "legacy-ho", "todo", "old", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  const card = { id: 1 };
  assert.equal(P.columnsOf(db, "card").includes("handover"), false);

  assert.deepEqual(P.migrate(db).applied, [5, 6, 7, 8, 9], "only v5-v9 run");
  assert.equal(P.schemaVersion(db), 9);
  assert.ok(P.columnsOf(db, "card").includes("handover"));
  assert.equal(P.getCard(db, project.projectId, card.id).handover, "");
  assert.deepEqual(P.migrate(db).applied, []);
});
