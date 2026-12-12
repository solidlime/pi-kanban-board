# ヘッダー全ボタン常設 + 成果物ベルト常設

モック: `plans/ui-header-belt.mock.css`（実ページに当てて撮影したもの。スクリーンショットはカード #32 に添付）

## 決めたこと（ユーザー承認済み）

1. ヘッダーの `その他 ▾` 開閉を廃止。全ボタンをヘッダーの常時 2 行目に出す。
2. 成果物を右サイドパネルから**画面下端の常設ベルト**へ。3 列の下、常に表示。
3. ヘッダーから 履歴・成果物 のトグルを削除。
   - 成果物はベルトへ移るのでトグル自体が不要。
   - 履歴はカード詳細にカード別履歴があるため全体フィードを廃止（`store.timeline` と詳細の履歴は残す）。
4. テンプレート/ビューのボタンは**残す**。ペインは保存フォームと適用ボタンを持ち、入口を消すと到達不能になるため（ルアン・メェイ BLOCK 指摘）。

## ルアン・メェイ レビュー（BLOCK → 反映済み）

- 帯は board の直後ではなく**全表示面の後ろ**に置く（モバイルの static 配置で graph/overview より上に来ないため）。下端の余白は `#app{padding-bottom:var(--band-h)}` + 各表面の height/min-height calc から `- var(--band-h)` で共通に確保する。
- `--band-h` は `offsetHeight`/`borderBoxSize` で測る（`contentRect` は padding/border 分足りない）。`parkPanels` は残す（ヘッダーの折り返しで高さが変わるため）。
- `.panel` は `bottom:var(--band-h,0px)` でベルトに被せない。`.selbar` / `.toast` も `calc(var(--band-h) + 16px)` に退避。
- `render.ts:1640` の選択バー off 条件から panelDeliv/panelHist を外す（帯を条件に入れると選択バーが永久に出ない）。
- `styles.css` の `:root` に `--band-h` を定義しない（`theme.test.mjs` が `:root` の未分類カスタムプロパティを色トークンとみなす）。`var(--band-h, 0px)` のフォールバックのみ。
- モバイル(≤900px)は帯を static にし、`--band-h` を使う calc/bottom/padding を media query で無効化する。
- 帯の中でスクロールする要素に `overscroll-behavior: contain`。

## 変更点

### web/src/render.ts
- `tools.hidden = true` と `toolsBtn`（`その他`）を削除。`.tools` は常時表示。
- 削除するボタン: `panelBtns.timeline`（履歴）、`panelBtns.deliverables`（成果物）。`templatesBtn`/`viewsBtn` は残す。
- ヘッダー 2 行目の順: [新規/フォーカス/停滞] | [全体/依存マップ/時間] | [テンプレート/ビュー] | [テーマ/密度]。通知は 1 行目のまま。
- `mkSidePanel(成果物)` を廃止し、`#deliverables` セクション（帯）を `root` の board の後ろに追加。
  - 見出し行: `成果物 (N)` + 並び順トグル（`ic del-sort`）+ 追加フォーム（`p-add`）。
  - 本体: 既存 `renderDelivPanel` の行生成をそのまま使い、`.p-list` を grid にする。
- 削除: `renderHistPanel` / `histPanelSig` / `eventLabel`（履歴専用なら）/ `panelHist*` フィールド / `panelWrap`（`.panels` ラッパ）/ `PanelKey` 型 / `mkSidePanel`。
- 可視制御: `view.band.hidden = !s.projectId`。1640 付近の「何か開いている」判定から panelDeliv/panelHist を外す。

### web/src/styles.css
- `.tools` を常時表示（`.board`, `.col` の高さから `--band-h` を引く）。
- `#deliverables`: `position:fixed;left:0;right:0;bottom:0;max-height:34vh`、中身だけスクロール、`--band-h` は ResizeObserver。
- 右ペイン（`.panel`）の `bottom` を `var(--band-h)` にして帯に被せない。
- `@media (max-width:900px)`: 帯を `position:static` にして板の後に流す（縦積みカードを覆わない）。

### web/src/app.ts / web/src/store.ts
- `store.panels {deliverables,timeline}` と `onTogglePanel` を削除。
- `saveUi`/復元（app.ts 27-28, 72）、`openPane`(604)、`doSaveTemplate`(681-682)、`onTogglePane` 側の panels 参照を整理。古い localStorage の `panels` は無視する。

### テスト
- `tests/e2e/ui-persist.test.mjs`: `store.panels` 前提の assert を新仕様へ更新（成果物の並び順は残るのでそこは維持）。
- 追加: ヘッダーに `その他` が無い / 帯が project 選択時に可視、の検査。

### ドライブバイ（別コミット）
- `web/src/render.ts:987` の `` `成果物 ($total)` `` → `` `成果物 (${total})` ``（`${}` 抜けで生の `$total` が出ていた）。

## 検証
- `npm run typecheck:v2` / `npm test` / `npm run test:v2`
- 実ブラウザ（headless Chromium + token URL）: ヘッダー 2 行目に全ボタン、成果物の追加と並べ替え、列の下端が帯に隠れないこと、1280 幅、900px 以下で帯が流しになること。
