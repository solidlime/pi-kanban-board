// The board's toggles are memory-only state that must survive a reload. The failure is quiet:
// a toggle that writes but never restores looks fine until the next refresh, when the done
// column comes back 60 cards long.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => readFileSync(path.resolve(here, "../../web/src", f), "utf8");
const render = read("render.ts");
const app = read("app.ts");
const store = read("store.ts");

test("the done column folds to its newest few, and only a done-kind column folds", () => {
  assert.match(store, /export const DONE_PREVIEW = \d+;/);
  // A project may name its done column anything; the kind is the truth, not the id.
  assert.match(render, /const foldable = isDoneColumn\(s, id\);/);
  assert.match(render, /foldable && !s\.doneOpen \? visible\.slice\(0, DONE_PREVIEW\)/,
    "the fold must slice the cards the column would otherwise draw");
  assert.match(render, /cv\.more\.hidden = !foldable \|\| visible\.length <= DONE_PREVIEW/,
    "the unfurl button belongs to the done column and appears only when it hides something");
});

test("the fold is a button under the column, and it only toggles display", () => {
  assert.match(render, /more\.addEventListener\('click', \(\) => h\.onToggleDone\(\)\)/);
  assert.match(render, /cv\.more\.setAttribute\('aria-pressed', String\(s\.doneOpen\)\)/);
  assert.match(app, /onToggleDone: \(\) => \{\s*store\.doneOpen = !store\.doneOpen;/);
  // The column count still reports every done card: folding is display only, never a filter.
  assert.match(render, /const n = cardsInColumn\(s, id\)\.length;/);
});

test("done fold / stale days / 成果物 sort ride in one key, restored before the first render", () => {
  assert.match(app, /const UI_KEY = 'kb\.v2\.ui'/);
  assert.match(app, /doneOpen: s\.doneOpen, staleDays: s\.staleDays, delSort: s\.delSort,/, "saveUi writes all three");
  // Module scope, not mount(): mount() renders immediately, so a later restore loses the first paint.
  assert.match(app, /const savedUi = readSavedUi\(\);[\s\S]*store\.doneOpen = savedUi\.doneOpen;/);
  assert.match(app, /store\.staleDays = savedUi\.staleDays;/);
  assert.match(app, /store\.delSort = savedUi\.delSort;/);
});

test("a stored panels key from the old UI is ignored, not restored", () => {
  // The deliverables panel (now the band inside the 成果物 tab) and the history panel (deleted) have no toggle
  // any more. A key nobody reads must not make the whole restore throw either.
  assert.doesNotMatch(app, /panels/, "app.ts still carries the deleted panel toggles");
  assert.doesNotMatch(app, /deliverables: o\.deliverables/);
  assert.match(app, /doneOpen: o\.doneOpen === true/, "the surviving keys still read the same object");
});

test("every write path saves, not just the toggle buttons", () => {
  assert.match(app, /onToggleDone: \(\) => \{[\s\S]*?saveUi\(store\);/, "onToggleDone saves the fold");
  assert.match(app, /store\.delSort = store\.delSort === 'old' \? 'new' : 'old';\s*saveUi\(store\);/, "the sort saves before it draws");
});

test("a broken or denied store falls back to closed instead of throwing", () => {
  assert.match(app, /if \(!raw \|\| typeof raw !== 'object'\) return none;/, "null must not reach the cast");
  assert.match(app, /catch \{ return none; \}/, "unparseable JSON must not take the board down on load");
  assert.match(app, /catch \{ \/\* private mode: the toggles just won't persist \*\/ \}/);
});

test("成果物の並びも同じキーに乗り、壊れた値は既定に戻る", () => {
  assert.match(store, /delSort: 'new' \| 'old';/);
  assert.match(store, /delSort: 'new',/, "既定は新→旧");
  assert.match(app, /delSort: o\.delSort === 'old' \? 'old' : 'new'/, "an unknown value is the default, not the last one");
  assert.match(app, /store\.delSort = savedUi\.delSort;/, "restored at module scope, before the first render");
});

test("ヘッダーの その他 は無い: 全ボタンが常時 2 行目に並ぶ", () => {
  assert.doesNotMatch(render, /その他/, "the disclosure button is gone");
  assert.doesNotMatch(render, /tools\.hidden/, ".tools is a row, not a drawer");
  assert.doesNotMatch(render, /panelBtns|onTogglePanel/, "no panel toggles remain in the header");
});

test("テンプレート/ビューの画面入口は無い: テーマと密度は 1 行目", () => {
  assert.doesNotMatch(render, /templatesBtn|viewsBtn/, "the pane toggles are gone from the header");
  assert.doesNotMatch(render, /paneTemplates|paneViews|renderTemplates|renderViews/, "the panes are gone");
  assert.doesNotMatch(app, /onTemplateFromCard|onSaveView|doApplyView/, "the handlers are gone too");
  // Theme and density are not project-scoped, so they belong in the first row.
  assert.match(render, /top\.append\(brand, pick, searchWrap, el\('div', 'grow'\), spin, notifBtn, themeBtn, densityBtn, tools\);/);
});

test("成果物の帯はタブの頭に移り、タブが閉じている間だけ隠れる", () => {
  assert.match(render, /band\.id = 'deliverables';/);
  // 板の下に残すと、全面タブの裏で帯だけが覗く。行き先はタブの一番上、Review Board の上。
  assert.match(render, /deliv\.append\(band, review\);/,
    "the band is the tab's top strip, not a sibling of the board");
  assert.match(render, /root\.append\([\s\S]*?notifPane\.aside, deliv, toast\);/,
    "the tab is the last surface in root");
  assert.match(render, /const delivOn = s\.deliv && !s\.overview && !s\.graph && !s\.gantt && Boolean\(s\.projectId\);/);
  assert.match(render, /view\.band\.hidden = !delivOn;/, "the band lives and dies with the tab");
  // 全面表示の間は板も焦点も引っ込む: 帯だけ残すとタブの裏で板が覗く。
  assert.match(render, /if \(s\.focus \|\| s\.graph \|\| s\.overview \|\| s\.gantt \|\| s\.deliv\) view\.board\.hidden = true;/);
  assert.match(render, /const shown = panelDeliverables\(s\);/, "the band keeps the old row generator");
});

test("帯の入力欄は描き直しで消えない", () => {
  // The band redraws on every poll, so rebuilding its head row would throw away a half-typed title.
  assert.match(render, /bandHead\.append\(bandCount, bandSort, bandGrip, el\('div', 'grow'\), bandForm\);/,
    "the head row is built once, in mount()");
  assert.doesNotMatch(render, /bandHead\.textContent = ''/, "a render must never clear the head");
  assert.match(render, /view\.bandCount\.textContent = headText;/, "only the count and the sort label change");
});

test("成果物の列幅はドラッグで変わる: 1fr ではなく CSS 変数で決める", () => {
  const css = read("styles.css");
  const line = css.split("\n").find(l => l.startsWith(".band .p-list{"));
  assert.ok(line, ".band .p-list is missing from styles.css");
  // 1fr はドラッグしてもブレークポイントを跨ぐまで見た目が変わらず、操作が死んで見える。
  assert.match(line, /repeat\(auto-fill,var\(--deliv-w,224px\)\)/);
  assert.doesNotMatch(line, /1fr|minmax\(/);
  assert.match(render, /clampDelivW\(/, "the drag and the keyboard share the one clamp");
});

test("--deliv-w は :root に置かない（theme テストが色トークンと読む）", () => {
  const css = read("styles.css");
  const at = css.indexOf(":root{");
  assert.notEqual(at, -1);
  assert.doesNotMatch(css.slice(at, css.indexOf("}", at)), /--deliv-w/);
  assert.match(css, /var\(--deliv-w,224px\)/, "the fallback is the only initial value");
});

test("幅は保存され、復元で clamp され、同じキーに乗る", () => {
  assert.match(store, /export function clampDelivW\(w: number\): number/);
  assert.match(store, /Math\.min\(520, Math\.max\(140, Math\.round\(w\)\)\)/, "the drag and the restore share one range");
  assert.match(store, /export function clampDelivW\(w: number\): number/);
  assert.match(app, /delivW: clampDelivW\(Number\(o\.delivW\)\)/,
    "a stored string or NaN is the default, and the range is enforced on read");
  assert.match(app, /doneOpen: s\.doneOpen, staleDays: s\.staleDays, delSort: s\.delSort,\n\s*\/\/[^\n]*\n\s*delivW: clampDelivW/,
    "the width rides in the same kb.v2.ui object");
  // 帯の見出しを描く前に効かせる: mount() の中で当てると最初の一枚だけ既定幅で描かれる。
  assert.match(app, /const savedUi = readSavedUi\(\);[\s\S]*?setProperty\('--deliv-w'/);
  // 保存はドラッグを離した時だけ。pointermove のたびに書かない。
  assert.match(app, /onDelivWidth: \(\) => saveUi\(store\)/);
  assert.match(render, /addEventListener\('pointerup'/, "the width is committed on release, not on every move");
});

test("帯の高さは --deliv-h 1本で決まり、未設定なら内容ぶん・上限 34vh", () => {
  const css = read("styles.css");
  const line = css.split("\n").find(l => l.startsWith(".band{"));
  assert.ok(line, ".band is missing from styles.css");
  // 未設定（--deliv-h なし）で今までどおり: 内容ぶんの高さ、上限 34vh。
  assert.match(line, /height:var\(--deliv-h,auto\)/);
  assert.match(line, /max-height:var\(--deliv-h,34vh\)/);
  // グリップは .band の中: 帯は最後の表面で、独立要素にすると板との位置合わせが要る。
  assert.match(render, /const bandResize = el\('button', 'band-resize'\)/);
  assert.match(render, /band\.append\(bandHead, bandBody, bandResize\)/, "the grip rides inside the band");
});

test("高さの範囲は 120px〜画面の7割で、clampDelivH 1箇所が持つ", () => {
  assert.match(store, /export function clampDelivH\(h: number\): number \| undefined/);
  assert.match(store, /Math\.min\(max, Math\.max\(120, Math\.round\(h\)\)\)/, "the drag, the keys and the restore share one range");
  assert.match(store, /Math\.round\([^;]*innerHeight[^;]*\* 0\.7\)/);
});

test("高さは kb.v2.ui に乗り、未設定は undefined のまま（0 で帯を潰さない）", () => {
  assert.match(app, /delivH: clampDelivH\(Number\(o\.delivH\)\)/,
    "a stored string or NaN is unset, and the range is enforced on read");
  assert.match(app, /delivH: clampDelivH\(parseFloat\(document\.documentElement\.style\.getPropertyValue\('--deliv-h'\) \?\? ''\)\)/,
    "the height rides in the same kb.v2.ui object, read off the CSS variable");
  // 復元は最初の描画前。<html> に置くのは保存側の読み取りと同じ要素に揃えるため。
  assert.match(app, /if \(savedUi\.delivH !== undefined\) document\.documentElement\.style\.setProperty\('--deliv-h'/);
  assert.match(app, /onDelivHeight: \(\) => saveUi\(store\)/);
  // 保存は離した時とキーだけ。pointermove のたびに書かない。
  assert.match(render, /bandResize\.addEventListener\('pointerup'/);
  assert.match(render, /if \(ev\.key !== 'ArrowUp' && ev\.key !== 'ArrowDown'\) return;/);
});

test("900px 以下ではグリップを出さず、--deliv-h も高さに使わない", () => {
  const css = read("styles.css");
  const at = css.indexOf("@media (max-width:900px)");
  assert.notEqual(at, -1);
  const block = css.slice(at);
  assert.match(block, /\.band\{position:static;max-height:none;height:auto;box-shadow:none\}/);
  assert.match(block, /\.band-resize\{display:none\}/);
});

test("グリップの当たり判定は 16px、見える線は 2px だけ", () => {
  const css = read("styles.css");
  const grip = css.split("\n").find(l => l.startsWith(".band-resize{"));
  assert.ok(grip, ".band-resize is missing from styles.css");
  // 8px では細すぎて掴めない。帯の下端に translateY(50%) なので、境目の上下 8px ずつが当たり範囲になる。
  assert.match(grip, /height:16px/);
  assert.match(grip, /bottom:0/, "the grip rides the band's bottom edge, between the strip and the table");
  // 見える線は .band の下端 1px。グリップの広がりは透明な当たり判定だけ。
  assert.match(css, /\.band\{position:relative;[^}]*border:1px solid var\(--line\)/);
  // hover で塗るのは境目の 2px の線だけ。16px を塗るとセパレートが太く見える。
  assert.match(css, /\.band-resize:hover::after,\.band-resize:focus-visible::after\{background:var\(--accent-line\)\}/);
  // 見出しは min-height の中央寄せだけで逃げる。padding-top を足すと境目が間延びする。
  const head = css.split("\n").find(l => l.startsWith(".band-h{"));
  assert.ok(head, ".band-h is missing from styles.css");
  assert.match(head, /padding:0 10px 0 14px/, "the head row must not pad itself away from the grip");
  assert.match(head, /min-height:42px/);
});

test("帯のカードは自分の成果物番号を先頭に出し、カード参照は文言で見分ける", () => {
  // sub の中身は id → kind → ref → カード の順。番号が2つ並ぶので、カード側は文言で区別する。
  const at = render.indexOf("const sub = el('div', 'p-sub');");
  assert.notEqual(at, -1, "renderDelivPanel lost its sub row");
  const sub = render.slice(at, at + 700);
  assert.match(sub, /^const sub = el\('div', 'p-sub'\);\s*sub\.append\(el\('span', 'chip cid', `#[$]\{d\.id\}`\)\);/,
    "the deliverable's own number is the first chip");
  assert.match(sub, /el\('span', 'chip kind', d\.kind\)/, "the kind chip stays");
  assert.match(sub, /const link = el\('button', 'link', `カード #[$]\{d\.cardId\}`\);/, "the card sits outside the band, so it needs a word to tell it apart");
  assert.match(sub, /link\.title = `カード #[$]\{d\.cardId\} を開く`;/);
  // 差分描画は sig を見て飛ばす。d.id が sig に無いと番号が古いまま残る。
  assert.match(render, /s\.deliverables\.map\(d => `[$]\{d\.id\}:/, "delivPanelSig already carries the id the sub now shows");
});

// 390px 級ではヘッダーが画面の半分近くを食う。畳まずに全ボタンを残すのが確定仕様なので、
// 触れる高さのまま密度だけ落とす。44px はカード追加や検索結果など指の主要面に残す。
const mobile = () => {
  const css = read("styles.css");
  const at = css.indexOf("@media (max-width:900px)");
  assert.notEqual(at, -1);
  return css.slice(at, css.indexOf("@media (max-width:600px)", at));
};

test("モバイルのヘッダーは 30px に詰める（畳まない・格納しない）", () => {
  const block = mobile();
  assert.match(block, /\.top button\{min-height:30px;font-size:12px;padding:3px 8px\}/);
  assert.match(block, /\.top select\{min-height:30px;font-size:13px;padding:3px 6px;max-width:48vw\}/);
  assert.match(block, /\.top \.ic\{min-width:28px;min-height:30px\}/);
  // 44px の汎用規則と特異度が並ぶので、同じ media 内の順序で勝たせる。
  assert.ok(block.indexOf(".toggle,.ic,.mv,.q-hit") < block.indexOf(".top button{"),
    "the header rules must come after the 44px group");
  // 全ボタン常設: ヘッダーから消す規則は置かない。
  assert.doesNotMatch(block, /\.(top|tools)[^{]*\{[^}]*display:none/);
});

test("ヘッダーの入力は 16px のまま（iOS の focus ズームを避ける）", () => {
  const block = mobile();
  assert.match(block, /input:not\(\[type=checkbox\]\):not\(\[type=radio\]\),select,textarea\{font-size:16px;min-height:44px\}/);
  // 高さだけ 32px に落とす。font-size は書かない（汎用規則の 16px を継承させる）。
  assert.match(block, /\.top input:not\(\[type=checkbox\]\):not\(\[type=radio\]\)\{min-height:32px;padding:3px 8px\}/);
  assert.match(block, /\.band-h \.p-add input\{width:auto;min-width:0;min-height:36px\}/,
    "170px fixed width pushes the band header past 390px");
});

test("検索結果行とカード追加ボタンは 44px のまま", () => {
  const block = mobile();
  assert.match(block, /\.toggle,\.ic,\.mv,\.q-hit,\.link,\.d-foot button,\.p-add button,\.newproj button,\.addrow button,\.loop button\{min-height:44px\}/);
  const after = block.slice(block.indexOf(".toggle,.ic,.mv,.q-hit"));
  assert.doesNotMatch(after, /(\.q-hit|\.addrow button)[^{]*\{[^}]*36px/, "the finger targets stay 44px");
});

// 390px では検索欄の flex-basis 260px と「全板」で 1 行目が埋まり、通知が 2 行目に落ちる。
// 900px 側の .top .search（特異度 2 クラス）を上書きするので、600px 側も .top .search で書く。
test("600px 以下では検索欄を縮めて通知まで 1 行に収める", () => {
  const css = read("styles.css");
  const at = css.indexOf("@media (max-width:600px)");
  assert.notEqual(at, -1);
  const block = css.slice(at, css.indexOf("\n}", at));
  assert.match(block, /\.top \.search\{flex:1 1 120px;min-width:0\}/);
});

