# Plan: nous 方式の注入 (request-only)

## 背景
v2 の注入は `before_agent_start` が返す **永続 custom message**。毎ターン session JSONL に
`custom_message customType=kanban-board` が積まれる（実測: 2026-11-27T15-26-11…jsonl の 7 行目）。
nous は `before_agent_start` で pending を作り、`context_with_system` で
**最新 user メッセージの直前**にリクエスト限りの user メッセージを挿す。履歴には残らない。

## 変更
| ファイル | 変更 |
|---|---|
| `src/agent/inject.ts` (新規) | 純関数 `withInjection(messages, injection)`（nous と同形） |
| `src/agent/adapter.ts` | `refreshInjection` が生成した text を返す（セッション毎に保持するため） |
| `extensions/kanban-v2.ts` | `before_agent_start` は pending Map を更新するだけ／`context_with_system` が `withInjection` を返す |
| `tests/integration/agent-adapter.test.mjs` | 新挙動＋純関数のテスト |
| `docs/FEATURE_MAP_V2.md` | 注入方式の記述を更新 |

## 決めたこと
- v2 のみ変更。v1 (`extensions/kanban.ts`) は読み込まれない legacy で、`tests/kanban-phase9.test.mjs` が
  「v1 は context_with_system を持たない」を固定している。
- pending は `sessionKeyOf(ctx)` キー（1 プロセス複数セッションで盤面が混ざらないように）。
- `messageType !== "user"` のターン（拡張起点の custom message）は注入しない = nous と同じ。
  wake は pi-web の本物の prompt なので注入は効く。
- 注入テキストは既存 `renderInjection` のまま（2000 文字上限・トークン非露出・project 盤面のみ）。

## 検証
`npm run typecheck:v2` / `node --test tests/integration/agent-adapter.test.mjs` / `npm run test:v2`
