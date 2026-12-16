// リロードで戻すビューは store の排他フラグから決める。renderView の可視優先順位が唯一の真実。
import test from "node:test";
import assert from "node:assert/strict";
import "./_load.mjs";

const { createStore, currentView } = await import("../../web/src/store.ts");

const withFlags = (flags = {}) => ({ ...createStore(), ...flags });

test("currentView: 既定は board", () => {
  assert.equal(currentView(withFlags()), "board");
});

test("currentView: overview > graph > gantt > deliv > board の優先順", () => {
  assert.equal(currentView(withFlags({ deliv: true })), "deliv");
  assert.equal(currentView(withFlags({ deliv: true, gantt: true })), "gantt");
  assert.equal(currentView(withFlags({ deliv: true, gantt: true, graph: true })), "graph");
  assert.equal(currentView(withFlags({ deliv: true, gantt: true, graph: true, overview: true })), "overview");
  assert.equal(currentView(withFlags({ overview: true })), "overview");
});
