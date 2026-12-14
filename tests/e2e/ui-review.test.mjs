// The 成果物 tab is a full surface: one toggle owns it, its filter is remembered, and the SSE
// stream only runs while it is open. Source-level like the rest of tests/e2e — the harness starts
// a real server but never a browser, so nothing here claims a rendering check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => readFileSync(path.join(here, "../../web/src", f), "utf8");
const render = read("render.ts");
const store = read("store.ts");
const app = read("app.ts");
const api = read("api.ts");
const css = read("styles.css");

test("成果物タブは記憶専用の排他面: reset で閉じ、開くとき他の全面表示を畳む", () => {
  assert.match(store, /deliv: boolean;/, "the mode lives in the store");
  assert.match(store, /deliv: false,/, "a fresh store starts on the board");
  assert.match(store, /s\.deliv = false;/, "resetBoard closes the tab");
  assert.match(app, /store\.deliv = !store\.deliv;[\s\S]{0,200}store\.overview = false; store\.graph = false; store\.gantt = false;/,
    "opening the tab folds every other surface");
  assert.match(render, /const delivOn = s\.deliv && !s\.overview && !s\.graph && !s\.gantt && Boolean\(s\.projectId\);/);
});

test("左ペインの絞り込みは kb.v2.ui に乗り、壊れた値は空に戻る", () => {
  assert.match(store, /delivFilter: string;/);
  assert.match(app, /delivFilter: typeof o\.delivFilter === 'string' \? o\.delivFilter : ''/);
  assert.match(app, /delivFilter: s\.delivFilter/, "the filter is written back with delSort");
  assert.match(render, /if \(document\.activeElement !== view\.delivFilter\) view\.delivFilter\.value = s\.delivFilter;/,
    "the box is refilled on render, but never under the caret");
});

test("SSE はタブが開いている間だけ張り、2回切れたら1度だけトーストして諦める", () => {
  assert.match(api, /new EventSource\('\/api\/events\/stream\?project=' \+ p\(project\)\)/);
  assert.match(api, /es\.addEventListener\('card_changed'/, "the stream is read through one event name");
  assert.match(app, /const want = store\.deliv && store\.projectId \? store\.projectId : null;/,
    "closing the tab or switching project closes the stream");
  assert.match(app, /events\?\.close\(\);/);
  assert.match(app, /showToast\(view, 'リアルタイム接続が切れたのでポーリング表示に切り替えます'\)/);
  assert.match(app, /onToggleDeliv: \(\) => \{[\s\S]{0,400}syncEvents\(\);/, "the toggle resubscribes");
});

test("判定は3つのラベルの排他: 押し直すと3つとも外れる", () => {
  assert.match(app, /const VERDICT_LABELS = \['pass', 'retake', 'hold'\];/);
  assert.match(app, /filter\(l => !VERDICT_LABELS\.includes\(l\)\)/, "old verdicts are dropped before the new one");
  assert.match(app, /if \(label\) labels\.push\(label\);/, "null = cleared, so nothing is pushed back");
  assert.match(render, /view\.h\.onVerdict\(key, on \? null : v\.label\)/, "a pressed segment clears instead of re-setting");
  assert.match(render, /aria-pressed/, "the chosen verdict is announced, not just coloured");
});

test("中央の表は6列で、見出しは貼り付き・数字は等幅", () => {
  assert.match(render, /for \(const label of \['成果物', '対象', '工程', '判定', 'コメント', '更新'\]\)/);
  assert.match(render, /td\.colSpan = 6;/, "an empty table still says why, across all six columns");
  assert.match(css, /\.rv-table th\{position:sticky;top:0/);
  assert.match(css, /\.rv-table\{[^}]*font-variant-numeric:tabular-nums/);
  assert.match(css, /@media \(max-width:1100px\)\{\s*\.rv\{grid-template-columns:minmax\(0,1fr\)\}/, "3 columns collapse to 1");
});

test("帯はタブ内の相対ブロック1本だけ: 画面下に貼り付く古い規則は消えている", () => {
  const bands = css.split("\n").filter(l => l.startsWith(".band{"));
  assert.equal(bands.length, 1, "a second .band rule wins by cascade and pins the band to the viewport");
  assert.match(bands[0], /position:relative/);
  assert.doesNotMatch(css, /\.band\{position:fixed/);
});

test("フィルタ空欄は review: ラベル（大小無視）のカードを並べる", () => {
  assert.match(render, /l\.toLowerCase\(\)\.startsWith\('review:'\)/, "an empty filter lists review: labels only");
  assert.match(render, /'review: ラベル ' \+ cards\.length/, "the count says which list this is");
  assert.match(render, /review:<名前>/, "an empty list says how to get on it");
  assert.doesNotMatch(render, /ラベルを入れるとカードが並ぶ/, "the box is no longer required to see anything");
});

test("cardId 未紐付けでも run: の値を持つ成果物をプレビューに使う（cardId が常に優先）", () => {
  assert.match(render, /function previewFor\(card: Card, deliverables: Deliverable\[\]\): Deliverable\[\]/);
  assert.match(render, /const linked = deliverables\.filter\(d => d\.cardId === card\.id\);\s*if \(linked\.length\) return linked;/,
    "a linked deliverable is never overridden by a guess");
  assert.match(render, /labelValue\(card, 'run:'\) \?\? card\.title/, "run: first, the title as the last resort");
  assert.match(render, /d\.ref\.toLowerCase\(\)\.includes\(v\)/, "the value is matched against ref");
  assert.match(render, /const linked = previewFor\(card, s\.deliverables\);/, "the review table reads through the helper");
});

test("中央表の描き直しを止めるのは、書きかけのコメント欄ひとつだけ", () => {
  assert.doesNotMatch(render, /if \(view\.delivTable\.contains\(document\.activeElement\)\) return;/,
    "the old guard froze the table while a segment button had focus");
  assert.match(render, /classList\.contains\('rv-body'\)[\s\S]{0,160}dataset\.saved/, "only a dirty comment box defers the render");
});

test("Enter は1度だけ保存する: blur の二重発火も判定との競合も無い", () => {
  assert.match(render, /input\.dataset\.saved = /, "the box remembers what it already sent");
  assert.doesNotMatch(render, /commit\(\); input\.blur\(\);/, "Enter must not blur into a second commit");
  assert.match(app, /onComment: doComment,/, "the comment handler is the chained one, not a bare doSave");
  assert.match(app, /function doComment\(key: CardKey, body: string\): void \{\s*void afterCardSave\(key,/, "comment saves queue behind the row's verdict save");
  assert.match(app, /afterCardSave\(key,[\s\S]{0,120}const cur = cardOf\(key\)/, "the queued task re-reads the live version");
});

test("保存の直列化はキーごと: 先行が settle していない間だけ待たせる", () => {
  assert.match(app, /const prev = cardChain\.get\(key\) \?\? Promise\.resolve\(\);/);
  assert.match(app, /const next: Promise<void> = prev\.catch\(\(\) => undefined\)\.then\(task\);/);
  assert.match(app, /if \(cardChain\.get\(key\) === next\) cardChain\.delete\(key\);/);
});
