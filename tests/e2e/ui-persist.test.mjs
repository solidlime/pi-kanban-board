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
const viewer = read("viewer.ts");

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
  assert.match(app, /onDelSort: sort => \{[\s\S]{0,120}saveUi\(store\);/, "the sort saves before it draws");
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

// #98: 詳細表の列ソートも kb.v2.ui に残り、rv-bar の新→旧/旧→新で解除される。
test("列ソートは保存・復元され、未知の列は既定 '' に落ち、delSort で解除される", () => {
  assert.match(store, /export type DelivSortCol = '' \| 'title' \| 'card' \| 'col' \| 'verdict' \| 'comment' \| 'updated';/);
  assert.match(store, /delCol: '', delColDir: 'asc',/, "既定は列ソートなし・昇順");
  assert.match(app, /delCol: s\.delCol, delColDir: s\.delColDir,/, "saveUi writes the column sort");
  assert.match(app, /store\.delCol = savedUi\.delCol;/);
  assert.match(app, /store\.delColDir = savedUi\.delColDir;/);
  assert.match(app, /delCol: typeof o\.delCol === 'string' && \(DELIV_SORT_COLS as readonly string\[\]\)\.includes\(o\.delCol\) \? o\.delCol as DelivSortCol : '',/,
    "unknown or missing columns fall back to no column sort");
  assert.match(app, /delColDir: o\.delColDir === 'desc' \? 'desc' : 'asc',/);
  assert.match(app, /onDelSort: sort => \{[\s\S]{0,140}store\.delSort = sort;\s*store\.delCol = '';\s*saveUi\(store\);\s*render\(\);\s*\},/,
    "rv-bar sort clears the column sort");
  assert.match(app, /onDelCol: col => \{[\s\S]{0,240}saveUi\(store\);\s*render\(\);\s*\},/,
    "column header click saves before drawing");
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
  assert.match(render, /top\.append\(brand, pick, searchWrap, overviewBtn, el\('div', 'grow'\), spin, sideBtn, themeBtn, densityBtn, tools\);/);
});

test("成果物タブはツールバー 1 行が唯一の操作列で、タブが閉じている間だけ隠れる", () => {
  const css = read("styles.css");
  // 帯は廃止: 中列のツールバー（追加・並び・表示切替）が唯一の操作列になった。
  assert.doesNotMatch(render, /band\.id = 'deliverables';/, "the band is gone from render.ts");
  assert.doesNotMatch(css, /\.band\{/, "and gone from styles.css");
  assert.match(render, /const rvBar = el\('div', 'rv-bar'\);/);
  assert.match(render, /deliv\.append\(review\);/, "the tab holds the review surface and nothing above it");
  assert.match(render, /root\.append\([\s\S]*?side, deliv, toast, foot\);/, "the tab is the last surface; only the build footer follows it");
  assert.match(render, /const delivOn = s\.deliv && !s\.overview && !s\.graph && !s\.gantt && Boolean\(s\.projectId\);/);
  assert.match(render, /view\.deliv\.hidden = !delivOn;/, "the toolbar lives and dies with the tab");
  // 全面表示の間は板も焦点も引っ込む: ツールバーだけ残すとタブの裏で板が覗く。
  assert.match(render, /if \(s\.focus \|\| s\.graph \|\| s\.overview \|\| s\.gantt \|\| s\.deliv\) view\.board\.hidden = true;/);
});

test("ツールバーは描き直しで検索欄を消さず、成果物の追加欄は廃止されている", () => {
  // The toolbar is built once, in mount(): rebuilding it on every poll would throw away a half-typed query.
  assert.doesNotMatch(render, /delivAddForm|onAddDeliverable|成果物を追加/, "rv-bar の追加欄は廃止（カード詳細の証跡添付に一本化）");
  assert.match(render, /rvBar\.append\(delivQuery, el\('div', 'grow'\), delivSort, rvVerdict, delivArchive, modeGroup, delivThumbWrap\);/,
    "the bar row is built once, in mount()");
  assert.doesNotMatch(render, /rvBar\.textContent = ''/, "a render must never clear the bar");
  assert.match(render, /view\.delivSort\.textContent = s\.delSort === 'old' \? '旧→新' : '新→旧';/,
    "only the sort label and the mode marks change");
});

test("サムネのグリッドは列数を固定せず、幅に応じて列を決める", () => {
  const css = read("styles.css");
  const line = css.split("\n").find(l => l.startsWith(".rv-thumbs{"));
  assert.ok(line, ".rv-thumbs is missing from styles.css");
  // 固定の列数は中列の幅で潰れる。列は幅から決める（帯の列幅ドラッグの代わり）。
  // 列の最小幅はスライダーの CSS 変数（既定 180px は var のフォールバック）。
  assert.match(line, /repeat\(auto-fill,minmax\(min\(var\(--rv-tw,180px\),100%\),1fr\)\)/);
  assert.doesNotMatch(line, /repeat\(\d/, "a fixed column count collapses on a narrow tab");
  // 900px 以下でも列幅はスライダー変数のまま（140px の上書きは幅を無視して高さだけ伸びていた）。
  const narrow = css.slice(css.indexOf("@media (max-width:900px)"), css.indexOf("@media (max-width:600px)"));
  assert.doesNotMatch(narrow, /\.rv-thumbs\{/, "narrow screens keep the slider's column min");
});

test("表示切替は表示中の片方だけを組み、書きかけのコメントで描き直しを止める", () => {
  assert.match(render, /view\.delivTable\.hidden = thumbs;\s*view\.delivThumbs\.hidden = !thumbs;/,
    "exactly one of the two views is visible");
  assert.match(render, /if \(view\.delivSig === key\) \{ syncReview\(view, s, cards\); return; \}/,
    "an unchanged cheap key is never rebuilt: only the verdicts and comments are synced in place");
  // 打っている最中に組み直すと入力が消える: 書きかけがある間は描き直さない（モード切替でも同じ）。
  assert.match(render, /ae\.classList\.contains\('rv-body'\) && view\.deliv\.contains\(ae\) && ae\.value !== \(ae\.dataset\.saved \?\? ''\)/);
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

test("中列は自前でスクロールし、ツールバーは上に貼り付く", () => {
  const css = read("styles.css");
  const main = css.split("\n").find(l => l.startsWith(".rv-main{"));
  assert.ok(main, ".rv-main is missing from styles.css");
  assert.match(main, /overflow:auto/);
  // 帯が高さを宣言した代わりに、中列が自分の高さに上限を持ってスクロールする。
  assert.match(main, /max-height:70vh/);
  const bar = css.split("\n").find(l => l.startsWith(".rv-bar{"));
  assert.ok(bar, ".rv-bar is missing from styles.css");
  assert.match(bar, /position:sticky;top:0/, "the bar rides the top of the column it scrolls in");
  assert.match(render, /rvMain\.append\(rvBar, delivTable, delivThumbs\);/, "the bar is inside the scrolling column");
  // グリップも高さ変数も無い: 帯を掴む要素は残っていない。
  assert.doesNotMatch(render, /bandResize|bandGrip/);
  assert.doesNotMatch(css, /\.band-resize/);
});

test("高さの範囲は 120px〜画面の7割で、clampDelivH 1箇所が持つ", () => {
  assert.match(store, /export function clampDelivH\(h: number\): number \| undefined/);
  assert.match(store, /Math\.min\(max, Math\.max\(120, Math\.round\(h\)\)\)/, "the drag, the keys and the restore share one range");
  assert.match(store, /Math\.round\([^;]*innerHeight[^;]*\* 0\.7\)/);
});

test("表示モードは専用キーに乗り、kb.v2.ui には混ぜない", () => {
  // 幅と高さは帯と一緒に消えた。残るのはモードだけで、寿命が違うのでキーを分ける。
  assert.match(app, /const DELIV_MODE_KEY = 'kb-deliv-mode';/);
  assert.doesNotMatch(app, /delivMode: s\.delivMode/, "the mode is not written into kb.v2.ui");
  assert.doesNotMatch(app, /delivMode: o\.delivMode/, "and not read from it");
  // 値は 'thumb' か 'table' の 2 つだけ: 壊れた値も未設定も詳細に戻る。
  assert.match(app, /function saveDelivMode\(mode: DelivMode\): void \{[\s\S]{0,120}localStorage\.setItem\(DELIV_MODE_KEY, mode\)/);
  assert.match(app, /catch \{ return 'table'; \}/, "a denied store means the table, not a crash on load");
});

test("1100px 以下ではレビュー 2 列を 1 列に積み、中列の高さ上限を外す", () => {
  const css = read("styles.css");
  const at = css.indexOf("@media (max-width:1100px)");
  assert.notEqual(at, -1);
  const block = css.slice(at);
  // 3 列のまま狭くすると表が潰れて読めない。狭いときは積む。
  assert.match(block, /\.rv\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(block, /\.rv-cards\{max-height:34vh\}/);
  assert.match(block, /\.rv-main\{max-height:none;overflow:visible\}/, "the column gives its height back when it is stacked");
  assert.match(block, /\.rv-bar\{top:calc\(var\(--top-h,45px\) \+ var\(--loop-h,0px\)\)\}/, "the bar sticks below the header and loop strip on page scroll");
});

test("各タブの頭と帯はスクロールでも固定される（loop 帯・rv-bar・ov-h）", () => {
  const css = read("styles.css");
  const loop = css.split("\n").find(l => l.startsWith(".loop{"));
  assert.ok(loop, ".loop is missing from styles.css");
  assert.match(loop, /position:sticky;top:var\(--top-h,45px\)/, "the loop strip rides under the sticky header");
  assert.match(css, /\.ov > \.ov-h,\.graph > \.ov-h,\.gantt > \.ov-h,\.focus > \.focus-h\{position:sticky;top:calc\(var\(--top-h,45px\) \+ var\(--loop-h,0px\)\)/, "view heads stay pinned below header+loop");
  assert.match(render, /root\.style\.setProperty\('--loop-h',/, "render measures the loop strip height into --loop-h");
  assert.match(render, /chromeObserver\.observe\(loopBar\)/, "the observer also watches the loop strip");
});

test("ツールバーの境目は 1px の線だけ、詳細/サムネの 2 ボタンは 1 つの輪郭", () => {
  const css = read("styles.css");
  const bar = css.split("\n").find(l => l.startsWith(".rv-bar{"));
  assert.ok(bar, ".rv-bar is missing from styles.css");
  // 帯との境目は 1px の線だけ。区切りを太らせると表が窮屈になる。
  assert.match(bar, /border-bottom:1px solid var\(--line\)/);
  assert.match(bar, /padding:8px 10px/);
  // 2 ボタンは 1 つの輪郭: 端だけ丸め、間は角のまま（境目の線を増やさない）。
  assert.match(css, /\.rv-mode\{display:inline-flex\}/);
  assert.match(css, /\.rv-mode \.rv-seg\{margin:0;border-radius:0\}/);
  assert.match(css, /\.rv-mode \.rv-seg:first-child\{border-radius:999px 0 0 999px\}/);
  assert.match(css, /\.rv-mode \.rv-seg:last-child\{border-radius:0 999px 999px 0\}/);
});

test("詳細表の行は自分のカード番号と版を持ち、成果物は表紙の 1 枚から開く", () => {
  // 帯のカードは行そのものになったので、カード参照の文言は要らなくなった。
  assert.match(render, /td\.append\(el\('span', 'cid', '#' \+ card\.id\), el\('span', 'rv-v', 'v' \+ card\.version\)\);/,
    "the row's own number leads the 更新 cell");
  assert.doesNotMatch(render, /カード #/, "the word-based card reference is gone with the band");
  assert.match(render, /const linked = deliverables\.filter\(d => d\.cardId === card\.id\)\.sort\(\(a, b\) => b\.id - a\.id\);/, "the link is the cardId, not a chip (newest first)");
  // #52: サムネのセルはカード番号の隣に、表示中の成果物の番号を別チップで出す（表は触らない）。
  assert.match(render, /meta\.append\(el\('span', 'chip cid', '#' \+ card\.id\)\);\n[\s\S]{0,140}成果物#' \+ linked\[0\]\.id/,
    "the card number leads the meta row, the deliverable's own id follows");
  assert.match(render, /if \(linked\.length\) cell\.append\(thumbButton\(linked\[0\], linked, 0\)\);/, "one cover per thumb cell");
  // 差分描画は安いキーを見て飛ばす。id がキーに無いと番号が古いまま残る。
  assert.match(render, /cards\.map\(c => \[c\.id, c\.title, c\.columnId, c\.ref \?\? '',/,
    "the cheap key carries the card id the row shows");
  assert.match(render, /s\.deliverables\.map\(d => \[d\.id, d\.cardId \?\? '', d\.kind, d\.ref, d\.title,/,
    "the deliverable id and its own kind / ref");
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
  assert.match(block, /input:not\(\[type=checkbox\]\):not\(\[type=radio\]\),select,textarea\{font-size:16px;min-height:38px\}/);
  // 高さだけ 32px に落とす。font-size は書かない（汎用規則の 16px を継承させる）。
  assert.match(block, /\.top input:not\(\[type=checkbox\]\):not\(\[type=radio\]\)\{min-height:32px;padding:3px 8px\}/);
  assert.match(block, /\.rv-bar \.p-add input\{width:auto;min-width:0;min-height:34px\}/,
    "the 170px fixed width in .rv-bar .p-add input pushes the toolbar past 390px");
});

test("検索結果行とカード追加ボタンは 38px のまま", () => {
  const block = mobile();
  assert.match(block, /\.toggle,\.ic,\.mv,\.q-hit,\.link,\.d-foot button,\.p-add button,\.newproj button,\.addrow button,\.loop button\{min-height:38px\}/);
  const after = block.slice(block.indexOf(".toggle,.ic,.mv,.q-hit"));
  assert.doesNotMatch(after, /(\.q-hit|\.addrow button)[^{]*\{[^}]*32px/, "the finger targets stay 38px");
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


test("基底の高さ 46px はセルのサムネに効かせない（セルは幅から高さが決まる）", () => {
  const css = read("styles.css");
  const base = css.split("\n").find(l => l.startsWith(".rv-thumb{"));
  assert.ok(base, ".rv-thumb is missing from styles.css");
  assert.match(base, /height:46px/, "the table's thumb keeps its size");
  // 実測: 703px 幅のセルでも 46px に張り付いていた（基底の height が勝っていた）。
  assert.match(css, /\.rv-tc \.rv-thumb\{[^}]*height:auto/, "the cell lets aspect-ratio decide the height");
});

// #50: 詳細表の孤立行はカード行の後ろに並び、グループの並びも delSort に従う。
test("詳細表の孤立行はカード行の後ろに並び、グループの並びも delSort に従う", () => {
  assert.match(render, /else if \(row\.group\) \{\s*view\.delivBody\.append\(orphanRow\(view, s, row\.group\)\);/, "orphan rows come last");
  assert.match(render, /\.\.\.cards\.map\(card => \(\{ \.\.\.cardSortRow\(s, card\), card \}\)\),\s*\.\.\.groups\.map\(group => \(\{ \.\.\.orphanSortRow\(group\), group \}\)\),/, "cards precede orphan groups");
  assert.match(render, /return groups\.filter\(g => verdictShown\(deliverableVerdictOf\(g\.newest\), s\.delivVerdict\)\)[\s\S]{0,300}\.sort\(\(a, b\) => \(a\.newest\.id - b\.newest\.id\) \* dir\);/, "groups keep the newest-verdict filter, then order by newest id in the stored direction");
  const orphanFns = render.slice(render.indexOf("function orphanDeliverables"), render.indexOf("function versBadge"));
  assert.equal(orphanFns.split("const dir = s.delSort === 'old' ? 1 : -1;").length - 1, 2, "the orphan list and the group list both follow the stored direction");
});

// ビューアは ←/→ キーだけだった: マウスだけの手には前後へ移る手段が無かった。
test("ビューアは ‹ › で前後の成果物へ移り、1 件のときは出さない", () => {
  assert.match(viewer, /const prevBtn = el\('button', 'ic'\);/, "one icon button, like the ✕");
  assert.match(viewer, /prevBtn\.textContent = '‹';/);
  assert.match(viewer, /prevBtn\.setAttribute\('aria-label', '前の成果物'\);/);
  assert.match(viewer, /const nextBtn = el\('button', 'ic'\);/);
  assert.match(viewer, /nextBtn\.textContent = '›';/);
  assert.match(viewer, /nextBtn\.setAttribute\('aria-label', '次の成果物'\);/);
  assert.match(viewer, /prevBtn\.addEventListener\('click', \(\) => show\(at - 1\)\);/, "the same show() the arrow key calls");
  assert.match(viewer, /nextBtn\.addEventListener\('click', \(\) => show\(at \+ 1\)\);/);
  assert.match(viewer, /head\.append\(cap, prevBtn, count, nextBtn, openLink, closeBtn\);/, "the arrows sit around the counter");
  assert.match(viewer, /count\.hidden = prevBtn\.hidden = nextBtn\.hidden = list\.length <= 1;/,
    "one item: the arrows go down with the counter");
  assert.match(viewer, /if \(ev\.key === 'ArrowLeft'\) \{ ev\.preventDefault\(\); show\(at - 1\); return; \}/,
    "the arrow keys keep their own path");
});


// #57: 判定フィルタも kb.v2.ui に残す。未知の値は「すべて」に落とす（保存が壊れても空にならない）。
test("判定フィルタは保存され、復元され、未知の値はすべてに落ちる", () => {
  assert.match(app, /delivFilter: s\.delivFilter, delivVerdict: s\.delivVerdict,/);
  assert.match(app, /delivVerdict: o\.delivVerdict === 'judged' \|\| o\.delivVerdict === 'unjudged' \? o\.delivVerdict : 'all',/,
    "a foreign value falls back to all");
  assert.match(app, /store\.delivVerdict = savedUi\.delivVerdict;/, "restored at boot");
  assert.match(app, /onDelivVerdict: v => \{\s*store\.delivVerdict = v;\s*if \(v === 'all'\) store\.delivArchiveOnly = false;\s*saveUi\(store\);\s*render\(\);\s*\},/,
    "set, save, redraw — and すべて clears the archive-only filter (#95)");
  assert.match(store, /deliv: false, delivFilter: '', delivVerdict: 'all',/, "a fresh store shows everything");
});


// #77: アーカイブだけ表示も kb.v2.ui に乗り、既定はオフ（通常表示）。壊れた値・欠落は false。
test("アーカイブだけ表示は保存され、復元され、欠落・壊れた値はオフに落ちる", () => {
  assert.match(store, /delivArchiveOnly: boolean;/);
  assert.match(store, /delivArchiveOnly: false,/, "a fresh store excludes nothing");
  assert.match(app, /delivArchiveOnly: false, pane: 'none' as const \};/, "the missing-value fallback is off");
  assert.match(app, /delivArchiveOnly: o\.delivArchiveOnly === true,/, "only a stored true turns it on");
  assert.match(app, /store\.delivArchiveOnly = savedUi\.delivArchiveOnly;/, "restored at boot");
  assert.match(app, /delivArchiveOnly: s\.delivArchiveOnly,/, "saveUi writes it");
  assert.match(app, /onToggleDelivArchive: \(\) => \{\s*store\.delivArchiveOnly = !store\.delivArchiveOnly;\s*saveUi\(store\);\s*render\(\);\s*\},/,
    "set, save, redraw");
});


// #89: リロード前のビュー（板/成果物/全体/依存マップ/時間）を kb.v2.ui に保存し、起動後に再表示する。
test("ビューも保存され、起動後にプロジェクト選択の後で同じ面を再表示する", () => {
  assert.match(store, /export type SavedView = 'board' \| 'deliv' \| 'overview' \| 'graph' \| 'gantt';/);
  assert.match(app, /view: currentView\(s\),/, "saveUi writes the visible view");
  assert.match(app, /view: o\.view === 'deliv' \|\| o\.view === 'overview' \|\| o\.view === 'graph' \|\| o\.view === 'gantt' \? o\.view : 'board',/,
    "unknown, missing and non-string values fall back to board");
  assert.match(app, /view: 'board' as const, doneOpen: false,/, "the no-storage fallback is the board");
  for (const handler of ["onToggleGantt", "onToggleOverview", "onToggleGraph", "onToggleDeliv"]) {
    assert.match(app, new RegExp(handler + ": \\(\\) => \\{[\\s\\S]{0,400}?saveUi\\(store\\);"), handler + " saves the visible view");
  }
  assert.match(app, /onToggleGraph: \(\) => \{\s*store\.graph = !store\.graph;\s*if \(store\.graph\) \{ store\.overview = false; store\.gantt = false; store\.pane = 'none'; \}/,
    "graph ON clears overview, so renderView (graph && !overview) can show it");
  assert.match(app, /onProject: \(slug\) => \{[\s\S]{0,120}?saveUi\(store\);/, "project switch saves");
  assert.match(app, /resetBoard\(store, slug\);\s*saveProject\(slug\);\s*saveUi\(store\);/, "project selection saves after resetBoard");
  assert.match(app, /case 'deliv': store\.deliv = true; syncEvents\(\); render\(\); void loadBoard\(\); break;/);
  assert.match(app, /case 'overview': store\.overview = true; store\.pane = 'none'; render\(\); void loadOverview\(\); break;/);
  assert.match(app, /case 'graph': store\.graph = true; store\.pane = 'none'; render\(\); void loadGraph\(\); break;/);
  assert.match(app, /case 'gantt': store\.gantt = true; store\.pane = 'none'; render\(\); break;/);
  assert.match(app, /await Promise\.allSettled\(\[loadMeta\(\), loadProjects\(\)\]\);[\s\S]{0,300}?if \(store\.projectId\) \{[\s\S]{0,600}?switch \(savedUi\.view\)/,
    "restore happens after loadProjects and only when a project exists");
});


// #92/#96: 通知・イベントは 1 つのサイドバーに統合し、タブ選択を kb.v2.ui に保存する。
test("サイドバーは pane を kb.v2.ui で保存・復元し、旧 eventsOpen を読み替える", () => {
  assert.match(store, /export type Pane = 'none' \| 'notifications' \| 'events';/);
  assert.match(store, /  pane: Pane;/);
  assert.match(store, /pane: 'none', overview: false,/);
  assert.doesNotMatch(store, /eventsOpen/);
  assert.doesNotMatch(app, /eventsOpen: s\.eventsOpen|store\.eventsOpen|onToggleEvents/);
  assert.match(app, /pane: o\.pane === 'notifications' \|\| o\.pane === 'events' \? o\.pane : o\.eventsOpen === true \? 'events' : 'none',/,
    "unknown values fall back to none and legacy eventsOpen opens the events tab");
  assert.match(app, /store\.pane = savedUi\.pane;/);
  assert.match(app, /delivFilter: s\.delivFilter, delivVerdict: s\.delivVerdict, delivQuery: s\.delivQuery, delivArchiveOnly: s\.delivArchiveOnly, pane: s\.pane,/);
  assert.match(app, /let lastSideTab: 'notifications' \| 'events' = 'notifications';/);
  assert.match(app, /onSideTab: tab => \{\s*store\.pane = tab;\s*lastSideTab = tab;\s*saveUi\(store\);\s*syncEvents\(\);\s*render\(\);\s*\},/,
    "set, save, resubscribe, redraw");
  assert.match(app, /onToggleSide: \(\) => \{\s*store\.pane = store\.pane !== 'none' \? 'none' : lastSideTab;\s*saveUi\(store\);\s*syncEvents\(\);\s*render\(\);\s*\},/,
    "toggle closes or restores the last tab");
  assert.match(app, /const want = \(store\.deliv \|\| store\.pane === 'events'\) && store\.projectId \? store\.projectId : null;/, "the events tab also keeps SSE open");
  assert.match(render, /view\.side\.hidden = s\.pane === 'none' \|\| !s\.projectId;/);
  assert.match(render, /view\.sideNotif\.hidden = s\.pane !== 'notifications';/);
  assert.match(render, /view\.sideEvents\.hidden = s\.pane !== 'events';/);
  assert.match(render, /toggle\(view\.sideBtn, s\.pane !== 'none'\);/);
});

test("#92 web の getTimeline は最新200件を loop.tick 抜きで取る", () => {
  assert.match(app, /getTimeline\(project\)/);
  const api = read("api.ts");
  assert.match(api, /api\/timeline\?project=\$\{p\(project\)\}&limit=\$\{p\(String\(limit\)\)\}&order=desc&exclude=loop\.tick/);
});
