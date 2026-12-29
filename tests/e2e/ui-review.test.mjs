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
const viewer = read("viewer.ts");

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
  assert.match(app, /const want = \(store\.deliv \|\| store\.pane === 'events'\) && store\.projectId \? store\.projectId : null;/,
    "closing the tab or switching project closes the stream");
  assert.match(app, /events\?\.close\(\);/);
  assert.match(app, /showToast\(view, 'リアルタイム接続が切れたのでポーリング表示に切り替えます'\)/);
  assert.match(app, /onToggleDeliv: \(\) => \{[\s\S]{0,400}syncEvents\(\);/, "the toggle resubscribes");
});

test("判定は5つのラベルの排他: 押し直すと5つとも外れる", () => {
  assert.match(app, /const VERDICT_LABELS: readonly string\[\] = VERDICTS\.map\(v => v\.label\);/, "the list comes from the one truth in store.ts");
  assert.match(app, /filter\(l => !VERDICT_LABELS\.includes\(l\)\)/, "old verdicts are dropped before the new one");
  assert.match(app, /if \(label\) labels\.push\(label\);/, "null = cleared, so nothing is pushed back");
  assert.match(render, /pick\(b\.classList\.contains\('on'\) \? null : v\.label\)/,
    "a pressed segment clears instead of re-setting — read from the DOM, so a synced .on is not stale");
  assert.match(render, /aria-pressed/, "the chosen verdict is announced, not just coloured");
});

test("判定ワードは 通過 / 要修正 / 確定 / 別カード / 中止 の順（旧 合格 / リテイク / 保留 は残さない）", () => {
  assert.match(store, /export type Verdict = 'pass' \| 'retake' \| 'final' \| 'spin' \| 'abort';/, "保存値は 5 つで固定");
  assert.match(store, /\{ label: 'pass', text: '通過' \},[\s\S]{0,80}\{ label: 'retake', text: '要修正' \},[\s\S]{0,80}\{ label: 'final', text: '確定' \},[\s\S]{0,80}\{ label: 'spin', text: '別カード' \},[\s\S]{0,80}\{ label: 'abort', text: '中止' \},/,
    "表示順は 通過 → 要修正 → 確定 → 別カード → 中止");

  assert.match(render, /' · 通過 ' \+ tally\.pass \+ ' \/ 要修正 ' \+ tally\.retake \+ ' \/ 確定 ' \+ tally\.final \+ ' \/ 別カード ' \+ tally\.spin \+ ' \/ 中止 ' \+ tally\.abort/,
    "左ペインの件数も同じ 5 語");
  for (const old of ['合格', 'リテイク', '保留']) assert.ok(!render.includes(old), `旧ワード ${old} は残さない`);
  assert.match(css, /\.rv-seg\.on\.final\{/, "確定 の色分けを足す");
  assert.match(css, /\.rv-dot\.final\{/);
  assert.match(css, /\.rv-dot\.abort\{background:var\(--muted\)\}/, "中止 の点は控えめに");
  assert.match(css, /\.rv-dot\.spin\{background:var\(--actor\)\}/, "別カード の点はアクセント系で区別する");
  assert.ok(!/\.rv-seg\.on\.hold\{/.test(css), "旧 hold の色分けは消す");
});

test("選択中の判定は判定ごとに背景・枠・文字を出し分ける（#71）", () => {
  // .rv-seg.on は 詳細/サムネ と すべて/判定済/未判定 も共有するので共通の背景は残す。判定別の
  // 指定を後に置いて上書きする（同じ詳細度なら後勝ち）。
  assert.ok(css.includes(".rv-seg.on{"), "共通の .rv-seg.on が消えている");
  const tint = {
    pass: ["--ok-bg", "--ok-deep", "--ok"],
    retake: ["--danger-bg", "--danger-deep", "--danger-fg"],
    final: ["--accent-bg", "--accent-line", "--accent"],
    spin: ["--panel-2", "--actor-line", "--actor"],
    abort: ["--sunken", "--muted", "--muted"],
  };
  for (const [v, [bg, border, color]] of Object.entries(tint)) {
    const rule = css.split("\n").find(l => l.startsWith(`.rv-seg.on.${v}{`));
    assert.ok(rule, `.rv-seg.on.${v} の指定が無い（未選択と見分けられない）`);
    assert.ok(css.indexOf(rule) > css.indexOf(".rv-seg.on{"), `.rv-seg.on.${v} は共通指定より後（上書きする位置）に置く`);
    assert.ok(rule.includes(`background:var(${bg})`), `${v} の背景は ${bg}`);
    assert.ok(rule.includes(`border-color:var(${border})`), `${v} の枠は ${border}`);
    assert.ok(rule.includes(`color:var(${color})`), `${v} の文字は ${color}`);
  }
});

test("#93 別カード(spin): 判定セグメントは5個、押すと verdict:spin が保存され色が付く", () => {
  assert.match(render, /function verdictSegs\(active: Verdict \| null, pick: \(v: Verdict \| null\) => void\): HTMLButtonElement\[\] \{\s*return VERDICTS\.map\(/,
    "5 セグメントは store の VERDICTS から作る（写しを持たない）");
  assert.match(render, /b\.addEventListener\('click', \(\) => pick\(b\.classList\.contains\('on'\) \? null : v\.label\)\);/,
    "押した値がそのまま pick に渡る（spin も同じ経路）");
  assert.match(render, /b\.classList\.toggle\(l\.label, on && l\.label === v\.label\);/, "spin も class でハイライトされる");
  assert.match(css, /\.rv-seg\.on\.spin\{[^}]*color:var\(--actor\)/, "spin の選択色");
  assert.match(css, /\.dvd-vd\.spin\{color:var\(--actor\)\}/, "spin のダイアログ表示色");
  assert.match(app, /const VERDICT_LABELS: readonly string\[\] = VERDICTS\.map\(v => v\.label\);/, "カードの保存は VERDICTS から作ったラベル一覧で排他");
  assert.match(app, /if \(label\) labels\.push\(label\);/, "spin もラベルとして保存される");
  assert.match(app, /await updateDeliverable\(project, deliverableId, \{ meta: \{ \.\.\.\(d\.meta \?\? \{\}\), verdict \} \}\);/,
    "孤立成果物は meta.verdict=spin に保存される");
});

test("モバイル ≤900px: 判定セグメントは 36px のタップ高さで、要修正 が折り返さない", () => {
  const from = css.indexOf('@media (max-width:900px)');
  const block = css.slice(from, css.indexOf('@media (max-width:600px)', from));
  assert.ok(from > 0 && block.length > 0, "900px のブロックがある");
  assert.match(block, /\.rv-seg\{[^}]*min-height:30px/, "判定セグメントは 30px に詰める");
  assert.match(block, /\.rv-seg\{[^}]*font-size:12px/, "判定セグメントは 12px");
  assert.match(block, /\.rv-seg\{[^}]*white-space:nowrap/, "要修正 が 2 行に割れない");
  assert.match(block, /\.rv-bar\{gap:3px 5px;padding:5px 8px\}/, "rv-bar の余白を詰める");
  assert.match(block, /\.rv-bar input\.rv-q\{min-height:32px;padding:3px 8px\}/, "検索欄を詰める（特異度を汎用 input に合わせる）");
  assert.match(block, /\.rv-h\{flex-wrap:wrap\}/, "左ペインの見出しは折り返す");
  assert.match(block, /\.rv-n\{[^}]*flex-basis:100%/, "件数は次の行に落として読み切る");
});

test("ポーリング等の背景ロードは quiet でヘッダーのスピナーを出さない", () => {
  assert.match(app, /async function loadBoard\(quiet = false\): Promise<void> \{/);
  assert.match(app, /if \(!quiet\) \{ store\.loading = true; render\(\); \}/);
  assert.match(app, /if \(seq === boardSeq\) \{ if \(!quiet\) store\.loading = false; render\(\); \}/);
  assert.match(app, /setInterval\(\(\) => \{ if \(!document\.hidden\) void loadBoard\(true\); \}, POLL_MS\);/,
    "polling is a background load");
  assert.match(app, /addEventListener\('visibilitychange', \(\) => \{[\s\S]{0,80}void loadBoard\(true\);/);
  assert.match(app, /addEventListener\('focus', \(\) => \{ void loadBoard\(true\); \}\);/);
  assert.match(app, /boardReload = setTimeout\(\(\) => \{ boardReload = undefined; void loadBoard\(true\); \}, 50\);/,
    "SSE-triggered reload is background too");
  assert.match(app, /await loadBoard\(\);/, "user actions still show the spinner");
});

test("モバイル ≤900px: 詳細表は行を積んで横に溢れない（判定 3 つは幅いっぱいに押せる）", () => {
  const from = css.indexOf('@media (max-width:900px)');
  const block = css.slice(from, css.indexOf('@media (max-width:600px)', from));
  assert.ok(from > 0 && block.length > 0, "900px のブロックがある");
  assert.match(block, /\.rv-table,\.rv-table tbody,\.rv-table tr,\.rv-table td\{display:block\}/,
    "6 列の min-content 合計は 390px を超える: 狭い幅では行をブロックに積む");
  assert.match(block, /\.rv-table thead\{display:none\}/, "積んだ行に見出しは無い");
  assert.match(block, /\.rv-table td\{[^}]*border:0/, "セルの罫線は行の罫線に任せる");
  assert.match(block, /\.rv-verdict\{white-space:normal\}/, "判定は折り返しを許可してはみ出させない");
  const base = css.slice(0, from);
  assert.ok(!/\.rv-table\{[^}]*display:block/.test(base), "デスクトップの表は table のまま");
});

test("中央の表は6列で、見出しは貼り付き・数字は等幅", () => {
  assert.match(render, /\{ col: 'title', label: '成果物' \}[\s\S]{0,400}\{ col: 'updated', label: '更新' \}/);
  assert.match(render, /td\.colSpan = 6;/, "an empty table still says why, across all six columns");
  assert.match(css, /\.rv-table th\{position:sticky;top:0/);
  assert.match(css, /\.rv-table\{[^}]*font-variant-numeric:tabular-nums/);
  assert.match(css, /@media \(max-width:1100px\)\{\s*\.rv\{grid-template-columns:minmax\(0,1fr\)\}/, "3 columns collapse to 1");
});

test("帯は廃止: 成果物はレビュー欄のツールバーに集約されている", () => {
  assert.doesNotMatch(render, /el\('section', 'band'\)/, "the tab no longer builds a band");
  assert.doesNotMatch(render, /view\.band\.hidden/, "nothing gates a band on the tab toggle");
  assert.doesNotMatch(css, /\.band\{/, "no .band rule survives in styles.css");
  assert.match(render, /deliv\.append\(review\);/, "the tab holds the review surface only");
});

test("ツールバー: 検索・並び・表示切替がレビュー表の上に 1 行で並ぶ（追加欄は廃止）", () => {
  assert.match(render, /const rvBar = el\('div', 'rv-bar'\);/);
  assert.match(render, /rvBar\.append\(delivQuery, el\('div', 'grow'\), delivSort, rvVerdict, delivArchive, modeGroup, delivThumbWrap\);/);
  assert.match(render, /rvMain\.append\(rvBar, delivTable, delivThumbs\);/, "the bar sits inside the scrolling column");
  assert.doesNotMatch(render, /delivAddForm\|onAddDeliverable\|成果物を追加/, "the rv-bar add form is gone; adding lives in card detail");
  assert.match(css, /\.rv-bar\{position:sticky;top:0/, "the toggles stay reachable down a long list");
});

test("表示切替は kb-deliv-mode に乗り、欠けた値は詳細へ戻る", () => {
  assert.match(store, /delivMode: DelivMode;/);
  assert.match(store, /delivMode: 'table',/, "a fresh store opens on the table");
  assert.match(app, /const DELIV_MODE_KEY = 'kb-deliv-mode';/);
  assert.match(app, /localStorage\.getItem\(DELIV_MODE_KEY\) === 'thumb' \? 'thumb' : 'table'/, "unknown or missing means the table");
  assert.match(app, /store\.delivMode = readDelivMode\(\);/);
  assert.match(app, /onDelivMode: mode => \{[\s\S]{0,120}saveDelivMode\(mode\);/, "the handler persists before drawing");
  assert.match(render, /modeTable\.addEventListener\('click', \(\) => h\.onDelivMode\('table'\)\);/);
  assert.match(render, /markMode\(view\.delivMode\.thumb, thumbs\);/, "the pressed button is the current view");
  assert.match(render, /s\.projectId, s\.delivFilter, s\.delSort, s\.delivVerdict, s\.delivMode,/, "the mode and the verdict filter are part of the redraw signature");
});

test("サムネ表示: 1 セル = 1 カードで、判定とコメントは詳細表と同じ部品", () => {
  assert.match(render, /const linked = previewFor\(card, s\.deliverables\);[\s\S]{0,200}thumbButton\(linked\[0\], linked, 0\)/, "the first linked file is the cover");
  assert.match(render, /if \(thumbs\) renderReviewThumbs\(view, s, cards, filter\);[\s\S]{0,60}else renderReviewTable\(view, s, cards, filter\);/, "only the visible view is built");
  assert.match(render, /cell\.append\(title, \.\.\.\(name \? \[name\] : \[\]\), meta, segs, cm\);/,
    "the file name sits between the title and the meta row");
  assert.match(render, /const cm = bodyInput\(view, card, key, linked\[0\]\);/,
    "the thumb cell edits the newest version's userComment");
  assert.match(render, /segs\.append\(\.\.\.verdictSegs\(verdictOf\(card\), verdictGate\(view, cm, v => view\.h\.onVerdict\(key, v\)\)\)\);/, "no second copy of the verdict segments");
  assert.match(render, /if \(used\.has\(d\.id\)\) continue;/, "orphan deliverables are the ones no card previews");
  assert.match(render, /el\('div', 'rv-dim', '成果物なし'\)/);
  assert.match(css, /\.rv-thumbs\{display:grid;grid-template-columns:repeat\(auto-fill,minmax\(min\(var\(--rv-tw,180px\),100%\),1fr\)\)/, "the column min is the slider's variable");
});

test("フィルタ空欄は review: ラベル（大小無視）のカードを並べる", () => {
  assert.match(store, /l\.toLowerCase\(\)\.startsWith\('review:'\)/, "an empty filter lists review: labels only (the rule reads the labels)");

  assert.match(render, /const cards = reviewCards\(s\)\.filter\(c => delivShowsCard\(s, c, q\)\);/, "the review board draws what reviewCards returns, narrowed by the search");
  assert.match(render, /s\.delivVerdict === 'all' \? \(filter \? '' : 'review: ラベル'\)/, "the count names the list it counted");
  assert.match(render, /review:<名前>/, "an empty list says how to get on it");
  assert.doesNotMatch(render, /ラベルを入れるとカードが並ぶ/, "the box is no longer required to see anything");
});

test("cardId 未紐付けでも run: の値を持つ成果物をプレビューに使う（cardId が常に優先）", () => {
  assert.match(render, /function previewFor\(card: Card, deliverables: Deliverable\[\]\): Deliverable\[\]/);
  assert.match(render, /const linked = deliverables\.filter\(d => d\.cardId === card\.id\)\.sort\(\(a, b\) => b\.id - a\.id\);\s*if \(linked\.length\) return linked;/,
    "a linked deliverable is never overridden by a guess, and the list is newest first");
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
  assert.match(app, /onComment: doComment,/, "cards without deliverables still fall back to doComment");
  assert.match(app, /function doComment\(key: CardKey, body: string\): void \{\s*void afterCardSave\(key,/, "comment saves queue behind the row's verdict save");
  assert.match(app, /afterCardSave\(key,[\s\S]{0,120}const cur = cardOf\(key\)/, "the queued task re-reads the live version");
});

test("保存の直列化はキーごと: 先行が settle していない間だけ待たせる", () => {
  assert.match(app, /const prev = cardChain\.get\(key\) \?\? Promise\.resolve\(\);/);
  assert.match(app, /const next: Promise<void> = prev\.catch\(\(\) => undefined\)\.then\(task\);/);
  assert.match(app, /if \(cardChain\.get\(key\) === next\) cardChain\.delete\(key\);/);
});

test("成果物が無いカードは自身の ref を表紙にする（紐付け > run: 一致 > ref の順）", () => {
  assert.match(api, /export const cardRefFileSrc = \(project: string, id: number\) =>/, "the bytes come from the card route");
  assert.match(api, /ref-file/, "the src is the card route, not the deliverable one");
  assert.match(render, /function cardRefThumb\(card: Card\): HTMLElement \| null/, "one helper for both views");
  assert.match(render, /const linked = previewFor\(card, s\.deliverables\);[\s\S]{0,120}cardRefThumb\(card\)/,
    "the ref only shows when previewFor found nothing");
  assert.match(render, /cell\.append\(cardRefThumb\(card\) \?\? el\('div', 'rv-dim', '成果物なし'\)\);/,
    "the thumb view keeps the empty label for a card with no ref either");
  assert.match(render, /td\.append\(cardRefThumb\(card\) \?\? el\('span', 'rv-dim', '成果物なし'\)\);/, "and so does the table");
  assert.match(render, /theViewer\(\)\.open\(\[\{ title: card\.title, name, fileSrc: src, viewSrc: src \}\], 0\)/,
    "a click opens the shared viewer on the card's own ref");
});

test("サムネの大きさ: ツールバーのスライダーが --rv-tw を即時に動かし、kb-deliv-thumb-size に残る", () => {
  // 効果はサムネ側だけ: 描き直さず CSS 変数を書き換える（表を組んでいるときも触らない）。
  assert.match(render, /const delivThumb = el\('input', 'rv-tw'\);/);
  assert.match(render, /delivThumb\.type = 'range';/);
  assert.match(render, /delivThumb\.min = '120';[\s\S]{0,120}delivThumb\.max = '1200';[\s\S]{0,120}delivThumb\.step = '10';/,
    "120–1200 を 10 刻みで");
  assert.match(render, /delivThumb\.setAttribute\('aria-label', 'サムネイルの大きさ'\);/);
  assert.match(render, /rvBar\.append\(delivQuery, el\('div', 'grow'\), delivSort, rvVerdict, delivArchive, modeGroup, delivThumbWrap\);/,
    "the slider sits in the bar, after the mode switch");
  assert.match(render, /delivThumb\.addEventListener\('input'[\s\S]{0,200}setProperty\('--rv-tw'[\s\S]{0,120}onDelivThumbSize/,
    "input writes the variable first and reports to the app");
  assert.match(render, /delivThumbs\.style\.setProperty\('--rv-tw', delivThumb\.valueAsNumber \+ 'px'\);/,
    "the container is sized at construction, before any input");

  assert.match(store, /delivThumbSize: number;/, "the size lives in the store");
  assert.match(store, /delivThumbSize: 180,/, "a fresh store opens at 180");
  assert.match(store, /export function clampDelivThumb\(n: number\): number/, "one place owns the range");
  assert.match(store, /Number\.isFinite\(n\) \? Math\.min\(1200, Math\.max\(120, Math\.round\(n\)\)\) : 180/,
    "120–1200、非数は既定 180");

  assert.match(app, /const DELIV_THUMB_KEY = 'kb-deliv-thumb-size';/);
  assert.match(app, /store\.delivThumbSize = readDelivThumbSize\(\);/);
  assert.match(app, /function readDelivThumbSize\(\): number \{[\s\S]{0,160}clampDelivThumb\(parseFloat/,
    "a missing or broken value falls back to the default, not to 0");
  assert.match(app, /onDelivThumbSize: n => \{[\s\S]{0,200}saveDelivThumbSize\(/, "the handler persists what the slider reports");
  assert.match(app, /onDelivThumbSize: n => \{[\s\S]{0,240}setProperty\('--rv-tw'/, "and writes the variable without a redraw");

  assert.match(css, /\.rv-thumbs\{display:grid;grid-template-columns:repeat\(auto-fill,minmax\(min\(var\(--rv-tw,180px\),100%\),1fr\)\)/);
  assert.match(css, /\.rv-tc \.rv-thumb\{[^}]*aspect-ratio:50\/27/, "180 → 97px keeps today's height");
  assert.match(css, /\.rv-tc \.rv-dim\{[^}]*aspect-ratio:50\/27/);
  assert.match(css, /\.rv-tw\{width:110px/);
});

test("狭画面でもサムネはスライダーの幅に従い、高さはセルの実幅から決まる", () => {
  // 900px 以下の 140px 上書きはスライダーを無視し、高さだけ伸びていたので消した。
  const narrow = css.slice(css.indexOf("@media (max-width:900px)"), css.indexOf("@media (max-width:600px)"));
  assert.doesNotMatch(narrow, /\.rv-thumbs\{/, "no column override on narrow screens");
  // 高さはスライダーの値ではなく実幅に追随させる（50/27 = 0.54 の逆数、現行比のまま）。
  assert.match(css, /\.rv-tc \.rv-thumb\{[^}]*aspect-ratio:50\/27/, "the thumb keeps the 0.54 ratio from its own width");
  assert.match(css, /\.rv-tc \.rv-dim\{[^}]*aspect-ratio:50\/27/);
  assert.doesNotMatch(css, /\.rv-tc \.rv-thumb\{[^}]*height:calc/, "the slider value no longer sets the height directly");
});

test("動画サムネは初期表示で読み込まず、ホバー/フォーカス/クリックで 1 回だけ読む", () => {
  const fn = render.match(/function videoThumb\([\s\S]*?\n\}/);
  assert.ok(fn, "videoThumb が render.ts に無い");
  const body = fn[0];
  assert.doesNotMatch(body, /vid\.src = src;/, "生成直後に src を付けない（metadata すら読みに行かせない）");
  assert.match(body, /vid\.preload = 'none';/);
  assert.match(body, /vid\.dataset\.src = src;/, "実URLは data-src に持つ");
  assert.doesNotMatch(body, /vid\.controls = true;[\s\S]{0,80}vid\.playsInline/, "the controls are not set while unloaded");
  assert.match(body, /el\('span', 'rv-vplay'\)/, "未読込のプレースホルダは CSS の三角");
  assert.match(render, /const VLOAD_EVENTS = \['pointerenter', 'focusin', 'click'\] as const;/,
    "ホバー・フォーカス・クリックの 3 つが契機");
  assert.match(body, /for \(const ev of VLOAD_EVENTS\) wrap\.addEventListener\(ev, load\);/, "all three are wired once");
  assert.match(body, /wrap\.removeEventListener\(ev, load\)/, "and taken off once the video is loaded");
  assert.match(body, /const url = vid\.dataset\.src;/, "読むのは data-src の中身");
  assert.match(body, /vid\.src = url;/, "that URL goes to src only on the first call");
  assert.ok(body.indexOf("vid.controls = true;") > body.indexOf("vid.src = url;"),
    "コントロールは読めてから出す");
  assert.match(body, /vid\.load\(\);/, "src を付けたら load() を呼ぶ");
  assert.match(body, /wrap\.querySelector\('\.rv-vplay'\)\?\.remove\(\);/, "読込んだらプレースホルダを消す");
  assert.match(body, /vid\.addEventListener\('click', e => e\.stopPropagation\(\)\);/, "a control click must not reach the button");
  assert.doesNotMatch(render, /\.muted = true;/, "the thumbnail keeps its audio for the controls");
  // 二重実装にしない: 成果物もカードの ref も同じ helper と kindOf を通る。
  // #58: 詳細表は「開く導線だけ」なのでインライン再生を頼まない。サムネ表示とカードの ref は従来どおり。
  assert.match(render, /open\.append\(videoThumb\(src, !oneClick\)\);/, "the detail row asks for a still, the grid for a player");
  assert.match(render, /open\.append\(videoThumb\(src\)\);\n/, "the card's own ref keeps the player");
  assert.equal(render.match(/const kind = kindOf\(/g)?.length, 2, "both paths ask the viewer's kindOf");
  assert.doesNotMatch(render, /const REF_(IMAGE|VIDEO) =/, "a second extension table is how m4v/ogv drifted apart");
  assert.match(render, /oneClick \? 'click' : video \? 'dblclick' : 'click'/,
    "サムネ表示では動画はダブルクリック、画像は 1 クリック（詳細行のサムネは 1 クリックで開く）");
  assert.match(render, /ダブルクリックで拡大/, "the video title says how to enlarge");
  assert.match(css, /\.rv-vwrap\{[^}]*position:relative/, "the placeholder is positioned over the video");
  assert.match(css, /\.rv-vplay\{[^}]*border-width:[^}]*transparent/, "the play mark is a CSS triangle, not an emoji");
  assert.doesNotMatch(render, /▶/, "no emoji glyph in the markup");
});

// #54: 縦長（ポートレート）動画はセルで切らない。画像は一覧性のため cover のまま、動画だけ contain。
test("動画サムネは contain、画像は cover（縦動画を切り取らない）", () => {
  assert.match(css, /\.rv-thumb img\{[^}]*object-fit:cover\}/, "画像は従来どおりセルを埋める");
  assert.match(css, /\.rv-thumb video\{[^}]*object-fit:contain\}/, "縦動画も全体を写す");
  assert.doesNotMatch(css, /\.rv-thumb (?:img|video),\.rv-thumb (?:img|video)\{/,
    "1 本の規則で画像と動画を同じ fit にしない");
});

test("画像サムネは loading=lazy / decoding=async", () => {
  const imgs = render.split("const img = el('img');").slice(1);
  assert.equal(imgs.length, 2, "thumbButton と cardRefThumb の両方が img を作る");
  for (const after of imgs) {
    const block = after.slice(0, 200);
    assert.match(block, /img\.loading = 'lazy';/, "off-screen thumbs must not be fetched");
    assert.match(block, /img\.decoding = 'async';/, "decode off the main thread");
  }
});

// #53: previewable deliverables all get a thumbnail. md/html/pdf shrink a page into the cell; the
// real URL sits in data-src so the first paint reads nothing (#51).
test("md / html / pdf のサムネは縮小 iframe で、初期表示では読まない", () => {
  assert.match(render, /import \{ deliverableItems, kindOf, meanLuma, mediaBox, posterCandidates, sharedViewer, stopMedia \} from '\.\/viewer\.js';/,
    "kind judgement comes from the viewer, not a third table");
  const fn = render.match(/function embedThumb\([\s\S]*?\n\}/);
  assert.ok(fn, "embedThumb が render.ts に無い");
  const body = fn[0];
  assert.match(body, /function embedThumb\(host: HTMLElement, src: string, sandbox: boolean\): void \{/,
    "an iframe with pointer-events:none cannot hear the hover — the button hosts the listener");
  assert.match(body, /fr\.dataset\.src = src;/, "実URLは data-src に持つ");
  assert.doesNotMatch(body, /fr\.src = src;/, "生成直後には読まない");
  assert.match(body, /const url = fr\.dataset\.src;/, "読むのは data-src の中身");
  assert.match(body, /fr\.src = url;/, "that URL goes to src only on the first call");
  assert.match(body, /fr\.loading = 'lazy';/);
  assert.match(body, /if \(sandbox\) fr\.setAttribute\('sandbox', ''\);/, "an empty sandbox refuses every script");
  assert.match(body, /for \(const ev of VLOAD_EVENTS\) host\.addEventListener\(ev, load\);/, "the video's three triggers");
  assert.match(body, /host\.removeEventListener\(ev, load\)/, "and taken off once the page is loaded");
  assert.match(body, /host\.append\(fr\);/, "the iframe lands in the button it listens on");
  assert.match(render, /kind === 'markdown'\) \{[\s\S]{0,200}?embedThumb\(open, deliverableViewSrc\(d\.projectId, d\.id\), true\);/,
    "md reuses the server's rendered page: no second markdown renderer in the browser");
  assert.match(render, /kind === 'html'\) \{[\s\S]{0,60}?embedThumb\(open, src, true\);/, "html keeps its scripts out");
  assert.match(render, /kind === 'pdf'\) \{[\s\S]{0,60}?embedThumb\(open, src, false\);/, "a pdf does not paint in a sandboxed frame");
  assert.match(render, /kind === 'html' \|\| kind === 'pdf'\) \{[\s\S]{0,200}?embedThumb\(open, src, kind === 'html'\);/,
    "a card ref has no /view page: html and pdf still shrink, md keeps the chip");
  assert.match(render, /\} else \{\s*open\.append\(el\('span', 'chip kind'/, "everything else keeps the chip");
  assert.match(css, /\.rv-thumb\{[^}]*position:relative/, "the iframe is positioned against the cell");
  assert.match(css, /\.rv-emb\{[^}]*position:absolute[^}]*pointer-events:none/,
    "the page fills the cell and swallows no click — the button keeps opening the viewer");
  assert.match(css, /\.rv-emb\{[^}]*transform:scale\(/, "the page is shrunk, not re-laid out at 72px");
  assert.match(css, /\.rv-emb\{[^}]*transform-origin:0 0/);
});

test("新旧ソートはカードの並びも孤立成果物の並びも反転させる", () => {
  assert.match(render, /const dir = s\.delSort === 'old' \? 1 : -1;/, "the same direction rule as panelDeliverables");
  assert.match(render, /\.sort\(\(a, b\) => \(a\.id - b\.id\) \* dir\)/, "the review cards follow delSort");
  assert.match(render, /\[\.\.\.s\.deliverables\]\.sort\(\(a, b\) => \(a\.id - b\.id\) \* dir\)/,
    "orphan deliverables follow the same direction");
});

test("サムネセルはカード番号とファイル名を出し、タイトルは2行まで折り返す", () => {
  // 口頭伝達は「#111 xxx.mp4」: 番号は meta 行の先頭、名前はタイトルの下の 1 行。
  assert.match(render, /meta\.append\(el\('span', 'chip cid', '#' \+ card\.id\)\);/, "the card number leads the meta row");
  assert.match(render, /function refName\(ref: string\): string \{[\s\S]{0,160}\.filter\(Boolean\)\.pop\(\)/,
    "one helper takes the basename of a path or a URL (the last '/' wins)");
  assert.match(render, /function refRow\(ref: string\): HTMLElement \| null \{\s*const name = refName\(ref\);/, "a missing name adds no empty line");
  assert.match(render, /row\.title = name;/, "the full name survives the ellipsis in title");
  assert.match(render, /refRow\(linked\[0\]\?\.ref \|\| card\.ref \|\| ''\)/, "the cell names the deliverable it shows, else the card's ref");
  assert.match(render, /cell\.append\(title, \.\.\.\(name \? \[name\] : \[\]\), meta, segs, cm\);/);
  assert.match(render, /cell\.append\(title, \.\.\.\(name \? \[name\] : \[\]\), thumbButton\(d, g\.all, g\.all\.length - 1\), \.\.\.\(badge \? \[badge\] : \[\]\), meta, segs, attachSelect\(view, s, g\.all\), cm\);/, "an orphan names its file too, and one cell stands for its versions (#52 added the meta row, #88 the comment box)");
  assert.match(css, /\.rv-tc \.rv-title\{[^}]*display:-webkit-box/);
  assert.match(css, /\.rv-tc \.rv-title\{[^}]*webkit-line-clamp:2/);
  assert.match(css, /\.rv-tc \.rv-title\{[^}]*overflow-wrap:anywhere/);
  assert.doesNotMatch(css, /\.rv-tc \.rv-title\{[^}]*white-space:nowrap/, "one ellipsized line hid the long file names");
});

test("孤立成果物はカードに紐付けられ、判定はカードセル側に出る", () => {
  assert.match(api, /export const updateDeliverable = \(project: string, id: number, patch: \{ cardId\?: number;/, "the client sends only the fields it owns");
  assert.ok(api.includes("req<{ deliverable: Deliverable }>('PATCH',"), "the client PATCHes the row itself");
  assert.ok(api.includes("/api/deliverables/${p(project)}/${p(String(id))}"), "one PATCH on the row's own URL");
  assert.match(render, /view\.h\.onAttachDeliverable\(targets\.map\(t => t\.id\), id\);/, "the select reports the ids of the cell (one per version)");
  assert.match(render, /sel\.setAttribute\('aria-label', 'カードに紐付け'\);/);
  assert.match(render, /el\('option', undefined, 'カードに紐付け…'\)/, "the placeholder is an empty value, never a card");
  assert.match(render, /el\('option', undefined, '#' \+ c\.id \+ ' ' \+ c\.title\)/);
  assert.match(app, /onAttachDeliverable: \(deliverableIds, cardId\) => \{ void doAttachDeliverable\(deliverableIds, cardId\); \}/);
  assert.match(app, /await Promise\.all\(deliverableIds\.map\(id => updateDeliverable\(project, id, \{ cardId \}\)\)\);/, "every version of the cell is attached in one go");
  assert.match(app, /async function doAttachDeliverable\(deliverableIds: readonly number\[\], cardId: number\): Promise<void> \{[\s\S]{0,900}await loadBoard\(\);/, "the board is re-read so the cell moves to its card");
});

test("孤立成果物の判定は成果物自身の meta.verdict に乗り、カード側に漏れない", () => {
  assert.match(store, /export const deliverableVerdictOf = \(d: Deliverable\): Verdict \| null =>[\s\S]{0,120}d\.meta\?\.verdict/,
    "the orphan verdict is read from the deliverable's own meta");
  assert.match(render, /function verdictSegs\(active: Verdict \| null, pick: \(v: Verdict \| null\) => void\)/,
    "one segment builder serves card and orphan");
  assert.match(render, /segs\.append\(\.\.\.verdictSegs\(deliverableVerdictOf\(d\), verdictGate\(view, cm, v => view\.h\.onDeliverableVerdict\(d\.id, v\)\)\)\);/,
    "the orphan cell aims the segments at the deliverable");
  assert.match(render, /segs, attachSelect\(view, s, g\.all\), cm\);/, "the verdict sits above the attach select, which reaches every version");
  assert.match(render, /onDeliverableVerdict\(deliverableId: number, verdict: Verdict \| null\): void;/,
    "the handler is declared on the Handlers type");
  assert.match(render, /withVerdict \? String\(d\.meta\?\.verdict \?\? ''\) : ''/,
    "the verdict only joins the cheap key while the verdict filter looks at it");
  assert.match(app, /await updateDeliverable\(project, deliverableId, \{ meta: \{ \.\.\.\(d\.meta \?\? \{\}\), verdict \} \}\);/,
    "only the verdict is replaced; the rest of meta survives");
  assert.match(app, /onDeliverableVerdict: \(deliverableId, verdict\) => \{ void doDeliverableVerdict\(deliverableId, verdict\); \}/);
  assert.match(api, /export const updateDeliverable = \(project: string, id: number, patch: \{[\s\S]{0,160}meta\?: Record<string, unknown> \}\)/,
    "the client may PATCH meta");
});

// #50: 版違い（v1 / v2 / _r1）の孤立成果物は 1 セルに束ね、出すのは最新 1 件だけにする。
// 正規化は純関数なので、実装を切り出して値で確かめる（文字列一致より強い）。
const grab = name => {
  const m = render.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} が render.ts に無い`);
  return m[0].replace(/: Deliverable/g, "").replace(/: string/g, "");
};
const { groupKey } = new Function(`${grab("refName")}\n${grab("groupKey")}\nreturn { groupKey };`)();
const byRef = ref => ({ projectId: "p", title: "", ref });
const byTitle = title => ({ projectId: "p", title, ref: "" });

test("孤立成果物のグループキー: 版トークン・拡張子・括弧書きを落とし、名残が無ければ元の値", () => {
  assert.equal(groupKey(byRef("/tmp/kb-test-v1.mp4")), "kb-test", "basename から拡張子と v1 を落とす");
  assert.equal(groupKey(byRef("/tmp/kb-test-v2.mp4")), "kb-test", "-v2 も同じキー");
  assert.equal(groupKey(byRef("sz4_xxx_r1.mp4")), "sz4_xxx", "_r1 は落とす");
  assert.equal(groupKey(byRef("sz4_xxx_r2.mp4")), "sz4_xxx", "_r2 も同じキー");
  assert.equal(groupKey(byTitle("テスト動画 v1")), "テスト動画", "ref が無ければタイトル、空白区切りの v1 も落とす");
  assert.equal(groupKey(byTitle("テスト動画 v3")), "テスト動画");
  assert.equal(groupKey(byRef("kb-test (v2).mp4")), "kb-test", "括弧書きは切り落とす");
  assert.equal(groupKey(byRef("kb-test-v1-ver2.webm")), "kb-test", "版トークンは繰り返し落とす");
  assert.equal(groupKey(byTitle("v2")), "v2", "名残が空なら元の文字列（単独グループ）");
  assert.notEqual(groupKey(byTitle("kb-test")), groupKey(byTitle("kb-other")), "別の成果物は束ねない");
});

test("版違いの孤立セルは 1 つ: 最新を出し、全N件バッジ・ビューアは全件・判定は最新", () => {
  assert.match(render, /function orphanDeliverables\(s: Store\): Deliverable\[\]/, "one orphan set for both views");
  assert.match(render, /interface OrphanGroup \{ newest: Deliverable; all: Deliverable\[\] \}/);
  assert.match(render, /function orphanGroups\(s: Store\): OrphanGroup\[\]/);
  assert.match(render, /all\.sort\(\(a, b\) => a\.id - b\.id\);/, "the viewer walks the versions oldest first");
  assert.match(render, /newest: all\[all\.length - 1\]/, "the representative is the newest (max id), whatever the sort");
  assert.match(render, /return groups\.filter\(g => verdictShown\(deliverableVerdictOf\(g\.newest\), s\.delivVerdict\)\)[\s\S]{0,600}\.sort\(\(a, b\) => \(a\.newest\.id - b\.newest\.id\) \* dir\);/, "groups follow delSort by their newest id, filtered by the newest verdict");
  assert.match(render, /for \(const g of orphanGroups\(s\)\)/, "one cell per group in the thumb view");
  assert.equal(render.split("thumbButton(d, g.all, g.all.length - 1").length - 1, 2,
    "the thumb cell and the table row both open the viewer on the whole group, at the newest");
  assert.match(render, /open\.addEventListener\(oneClick \? 'click' : video \? 'dblclick' : 'click',\s*\(\) => theViewer\(\)\.open\(deliverableItems\(list\), index\), oneClick\);/,
    "thumbButton hands the list it was given to the viewer, opened at index, on one click when asked");
  assert.match(render, /el\('span', 'chip rv-vers', '最新 · 全' \+ g\.all\.length \+ '件'\)/, "the badge says the cell stands for the newest of N");
  assert.match(render, /verdictSegs\(deliverableVerdictOf\(d\), verdictGate\(view, cm, v => view\.h\.onDeliverableVerdict\(d\.id, v\)\)\)/,
    "the segments write to the newest deliverable's own meta");
  assert.match(render, /attachSelect\(view, s, g\.all\)/, "the attach select carries the whole group");
  assert.match(css, /\.chip\.rv-vers\{/, "the badge has a style of its own");
});

test("詳細表の末尾にも孤立成果物が 1 行（グループ最新）で出る", () => {
  assert.match(render, /const groups = orphanGroups\(s\);/, "the table reads the same orphan set as the thumb view");
  assert.match(render, /if \(!cards\.length && !groups\.length\)/, "the empty message waits for both lists");
  assert.match(render, /\.\.\.cards\.map\(card => \(\{ \.\.\.cardSortRow\(s, card\), card \}\)\),\s*\.\.\.groups\.map\(group => \(\{ \.\.\.orphanSortRow\(group\), group \}\)\),/, "the card rows come first");
  assert.match(render, /else if \(row\.group\) \{\s*view\.delivBody\.append\(orphanRow\(view, s, row\.group\)\);/, "orphan rows land in the same sorted table");
  assert.match(render, /function orphanRow\(view: View, s: Store, g: OrphanGroup\): HTMLElement/);
  const row = grab("orphanRow");
  assert.match(row, /'未紐付け'/, "the stage cell says the file has no card");
  assert.match(row, /attachSelect\(view, s, g\.all\)/, "the select rides in the stage cell");
  assert.doesNotMatch(row, /bodyInput/, "no card means no card comment box");
  assert.match(row, /cm\.append\(cmInput\);/, "an orphan writes its own meta.userComment instead (#75)");
  assert.doesNotMatch(row, /cardRefThumb/, "an orphan shows its own file, never the card's ref");
  assert.match(row, /upd\.append\(el\('span', 'cid', '#' \+ d\.id\)\)/, "the 更新 cell stands the deliverable id in for the card's");
  assert.match(row, /tr\.append\(deliv, what, stage, verdict, cm, upd\);/, "six cells, the comment one is the deliverable's own");
});

// #52: 口頭ではカード番号より成果物番号で呼ぶことが多い。表示中の成果物の id をセルにも出す
// （カード番号のチップとは別クラスにして、どちらの番号かを見分けられるようにする）。
test("サムネセルは表示中の成果物の番号を別チップで出す（カード番号はそのまま）", () => {
  assert.match(render, /if \(linked\[0\]\) meta\.append\(el\('span', 'chip cid dcid', '成果物#' \+ linked\[0\]\.id\)\);/,
    "the card cell names the deliverable it shows, after the card number");
  assert.match(render, /meta\.append\(el\('span', 'chip cid dcid', '成果物#' \+ d\.id\)\);/,
    "the orphan cell names the newest of its versions");
  assert.match(css, /\.chip\.dcid\{/, "the deliverable number has a look of its own");
  // 成果物が無いセル（カード自身の ref だけ）はカード番号だけで足りる。
  assert.doesNotMatch(render, /成果物#' \+ card\.id/, "a card's own id is never the deliverable's");
});

// #56(1): 詳細表のサムネは 1 回で開く。表のセルは小さく、動画はダブルクリックを狙えないので、
// 表の行だけ click を capture で受けてビューアを開く（読み込み済み動画は自分で click を止めるため）。
// サムネ表示の 1 クリック再生 / ダブルクリック拡大はそのまま。
test("詳細表のサムネは1クリックでビューアを開く（動画も・サムネ表示は従来どおり）", () => {
  assert.match(render, /function thumbButton\(d: Deliverable, list: readonly Deliverable\[\], index: number, oneClick = false\): HTMLElement/,
    "one flag, not a second button component");
  assert.match(render, /open\.addEventListener\(oneClick \? 'click' : video \? 'dblclick' : 'click',[\s\S]{0,120}oneClick\);/,
    "the flag decides both the event and whether the listener captures");
  assert.match(render, /thumbButton\(d, linked, i, true\)/, "the table's cell opens on a single click");
  assert.match(render, /deliv\.append\(thumbButton\(d, g\.all, g\.all\.length - 1, true\)\);/,
    "so does an orphan row");
  assert.match(render, /if \(linked\.length\) cell\.append\(thumbButton\(linked\[0\], linked, 0\)\);/, "the thumb card cell keeps one click = play");
  assert.match(render, /thumbButton\(d, g\.all, g\.all\.length - 1\), \.\.\.\(badge/, "the orphan thumb cell is untouched");
});

// #56(2): タイトルは素の div をやめてボタンにし、成果物ダイアログを開く。押す先はその成果物
// （カードの成果物なら代表、孤立成果物なら自分自身）。行の選択は止めない。
test("成果物タイトルを押すと成果物ダイアログが開く（表・サムネ両方）", () => {
  assert.match(render, /function titleButton\(view: View, text: string, s: Store, d\?: Deliverable\): HTMLElement/);
  assert.match(render, /const open = el\('button', 'rv-title rv-topen', text\);/, "a real button: keyboard reachable");
  assert.match(render, /open\.addEventListener\('click', \(\) => showDeliverableDialog\(view, s, d\)\);/, "closed over the deliverable, not the card");
  assert.match(render, /delivCell\(s, card\), whatCell\(view, s, card\)/, "the table row passes the store down");
  assert.match(render, /td\.append\(titleButton\(view, card\.title, s, linked\[0\]\)\);/, "a card row opens its representative deliverable");
  assert.match(render, /what\.append\(titleButton\(view, d\.title, s, d\)\);/, "an orphan row opens its own deliverable");
  assert.match(render, /const title = titleButton\(view, card\.title, s, linked\[0\]\);/, "the thumb card cell shares the part");
  assert.match(render, /const title = titleButton\(view, d\.title, s, d\);/, "so does the thumb orphan cell");
  // 成果物の無いカードは押す先が無い: div のまま（行の選択もタイトルも今までどおり）。
  assert.match(render, /const div = el\('div', 'rv-title', text\);/, "no deliverable, no button");
  assert.doesNotMatch(grab("titleButton"), /stopPropagation/, "the click still reaches the row, so picking keeps working");
});

test("成果物ダイアログの中身: 素性・紐付け・版・履歴・判定とコメント", () => {
  assert.match(render, /function showDeliverableDialog\(view: View, s: Store, d: Deliverable\): void/, "one entry point for every title");
  assert.match(render, /function deliverableDialog\(\): HTMLDialogElement/, "one <dialog> reused, like viewer / detail");
  assert.match(render, /dl\.addEventListener\('cancel', ev => \{ ev\.preventDefault\(\); dl\.close\(\); \}\)/, "Esc closes");
  assert.match(render, /if \(ev\.target === dl\) dl\.close\(\);/, "the backdrop closes");
  assert.match(render, /el\('button', 'dvd-x', '×'\)/, "and so does the ×");
  for (const label of ["ファイル", "紐付け先", "版", "履歴", "判定"]) {
    assert.ok(render.includes("dvdSection('" + label), "the dialog keeps a " + label + " section");
  }
  assert.match(render, /const card = d\.cardId \? Object\.values\(s\.cards\)\.find\(c => c\.id === d\.cardId\) \?\? null : null;/,
    "the link comes from cardId, not from the preview order");
  assert.match(render, /'#' \+ card\.id \+ ' ' \+ card\.title/, "a linked card shows its number and title");
  assert.match(render, /'未紐付け'/, "an orphan says so");
  // 版: カード紐付けはそのカードの全添付（ファイル名の版トークンに依らない）、孤立は groupKey。新しい順に。
  assert.match(render, /function versionsOf\(s: Store, d: Deliverable\): Deliverable\[\]/);
  assert.match(render, /d\.cardId != null\s*\?\s*s\.deliverables\.filter\(o => o\.cardId === d\.cardId\)/,
    "a linked deliverable lists every attachment of its card");
  assert.match(render, /: s\.deliverables\.filter\(o => groupKey\(o\) === groupKey\(d\)\)/, "an orphan still groups by filename");
  assert.match(render, /return same\.sort\(\(a, b\) => b\.id - a\.id\);/, "newest first");
  assert.match(render, /el\('span', 'chip rv-vers', '最新'\)/, "the newest version is marked");
  // 履歴: その成果物の deliverable.* だけを古い順に、右ペインと同じ行部品で。
  assert.match(render, /function deliverableEventsOf\(s: Store, id: number\): TimelineEvent\[\]/);
  assert.match(render, /e\.entityType === 'deliverable' && e\.entityId\.slice\(e\.entityId\.lastIndexOf\('#'\) \+ 1\) === String\(id\)/,
    "filtered on the target id");
  assert.match(render, /function eventRow\(e: TimelineEvent\): HTMLElement/, "the pane and the dialog share one row");
  assert.match(render, /for \(const e of events\) view\.evBody\.append\(eventRow\(e\)\);/, "the pane uses it too");
  assert.match(render, /import type \{ TimelineEvent \} from '\.\.\/\.\.\/src\/shared\/events\.js';/);
  // 判定とコメント: カードがあればカードの判定/コメント、無ければ成果物の meta.verdict。
  assert.match(render, /vd = card \? verdictOf\(card\) : deliverableVerdictOf\(d\)/, "the verdict follows the target");
  assert.match(render, /VERDICTS\.find\(v => v\.label === vd\)\?\.text \?\? '未判定'/, "通過 / 要修正 / 確定 / 中止, or nothing yet");
  assert.doesNotMatch(render, /const comment = card\?\.body \?\? ''/, "card.body is no longer the dialog comment");
  assert.match(render, /box\.append\(dvdSection\('コメント', delivCommentInput\(view, d\)\)\);/, "every dialog edits the selected version's userComment");
  assert.match(render, /const agent = String\(o\.meta\?\.comment \?\? ''\)\.trim\(\);\s*if \(agent\) row\.append\(el\('span', 'dvd-vcm dvd-acm', 'エージェント: ' \+ agent\)\);/, "each version row shows the agent memo");
  assert.match(render, /const user = String\(o\.meta\?\.userComment \?\? ''\)\.trim\(\);\s*if \(user\) row\.append\(el\('span', 'dvd-vcm dvd-ucm', 'ユーザー: ' \+ user\)\);/, "and the user comment");
  assert.match(css, /\.dvd\{[^}]*width:min\(760px,94vw\)/, "never wider than the phone");
});

// #56(3): 何を作ったか（成果物一覧）を先に読み、カード一覧は後。モバイルでもこの順。
test("成果物タブのカラム順は 成果物一覧 → カード一覧（イベントは右ドロワー）", () => {
  assert.match(render, /review\.append\(rvMain, rvSide\);/, "DOM order puts the deliverables first");
  assert.match(css, /\.rv-side\{order:-1\}/, "the narrow card pane still takes the left grid column on desktop");
  assert.match(css, /@media \(max-width:1100px\)\{[\s\S]*\.rv-side\{order:0\}/, "and stacks under the deliverables on mobile");
});

// #56(4): 更新が来るたびに先頭へ跳ねる／入力と読書を壊すのをやめる。
test("外部更新の再描画はスクロールを保ち、入力中・ダイアログ中は保留して1回にまとめる", () => {
  assert.match(app, /const SCROLLERS = '\.rv-main,\.rv-cards,\.rv-ev,\.board,\.cards';/, "the panes that scroll");
  assert.match(app, /const tops = keep\.map\(n => n\.scrollTop\);/, "measured before the paint");
  assert.match(app, /keep\.forEach\(\(n, i\) => \{ if \(n\.scrollTop !== tops\[i\]\) n\.scrollTop = tops\[i\]; \}\);/,
    "put back after it");
  assert.match(app, /function holdRender\(\): boolean/, "one predicate decides whether to paint");
  assert.match(app, /active instanceof HTMLInputElement && active\.classList\.contains\('rv-body'\)/, "typing a comment holds the paint");
  assert.match(app, /document\.querySelector\('dialog\[open\]'\) !== null/, "an open dialog holds it too");
  assert.match(app, /if \(holdRender\(\)\) \{ renderPending = true; return; \}/, "the update is remembered, not dropped");
  assert.match(app, /document\.addEventListener\('focusout'[\s\S]{0,160}setTimeout\(flushRender, 0\)/, "leaving the field flushes it");
  assert.match(app, /document\.addEventListener\('close', \(\) => setTimeout\(flushRender, 0\), true\)/, "so does closing a dialog");
});


// #56(1) 実機の追加欠陥: 実マウスだと pointerenter で読み込まれた <video controls> がクリックを
// 食べ、document まで click が届かなかった（合成クリックでは再現しない）。詳細表の動画だけ
// video を透過させてボタンへ通す。サムネ表示は自前で再生するので触らない。
test("詳細表の動画サムネは video を透過させ、実クリックをボタンへ通す", () => {
  assert.match(render, /if \(oneClick && video\) open\.classList\.add\('rv-vq'\);/, "only the detail row's video button gets the class");
  assert.match(css, /\.rv-thumb\.rv-vq video\{pointer-events:none\}/, "the loaded video stops eating the click");
  assert.doesNotMatch(css, /\.rv-thumb video\{[^}]*pointer-events:none/, "the thumb view still plays on one click");
  assert.match(css, /\.rv-thumb video\{display:block;width:100%;height:100%;object-fit:contain\}/, "the layout rule is untouched");
});



// #57: 判定フィルタ（すべて / 判定済 / 未判定）は delSort の隣に出て、並びを変えずに出すものだけを絞る。
test("判定フィルタ: 3 ボタンが帯に出て、押すと onDelivVerdict に自分の値が渡る", () => {
  assert.match(render, /const rvVerdictSeg: Record<DelivVerdict, HTMLButtonElement> = \{/);
  assert.match(render, /all: el\('button', 'rv-seg', 'すべて'\),/);
  assert.match(render, /judged: el\('button', 'rv-seg', '判定済'\),/);
  assert.match(render, /unjudged: el\('button', 'rv-seg', '未判定'\),/);
  assert.match(render, /b\.addEventListener\('click', \(\) => h\.onDelivVerdict\(v\)\);/, "each segment carries its own value");
  assert.match(render, /rvVerdict\.append\(\.\.\.Object\.values\(rvVerdictSeg\)\);/, "the three share one segmented group");
  assert.match(render, /delivVerdictSeg: rvVerdictSeg,/, "the view holds the buttons for the per-render sync");
  assert.match(render, /for \(const v of \['all', 'judged', 'unjudged'\] as const\) markMode\(view\.delivVerdictSeg\[v\], s\.delivVerdict === v\);/,
    "every render re-marks the pressed segment (.on + aria-pressed)");
  assert.match(render, /onDelivVerdict\(v: DelivVerdict\): void;/, "the handler is on the interface");
  assert.match(render, /const cards = reviewCards\(s\)\.filter\(c => delivShowsCard\(s, c, q\)\);/, "the filter runs before anything is drawn, search included");
});

test("判定の語彙は store.ts が唯一の真実（render.ts は二重定義しない）", () => {
  assert.match(store, /export const VERDICTS: \{ label: Verdict; text: string \}\[\] = \[/);
  assert.match(store, /export function verdictShown\(v: Verdict \| null, pick: DelivVerdict\): boolean \{/);
  assert.match(store, /export function reviewCards\(s: Store\): Card\[\] \{/);
  assert.doesNotMatch(render, /const VERDICTS: Record<Verdict, string>/);
  assert.doesNotMatch(render, /function verdictIn\(/);
  assert.doesNotMatch(render, /const verdictOf = /);
  assert.doesNotMatch(render, /const deliverableVerdictOf = /);
});

// #58: 詳細表の動画サムネは「小さい枠でコントロール付き再生」をやめ、最初のフレーム 1 枚と
// 再生の三角だけにする。クリックは従来どおりビューア（.rv-vq の透過 + capture の click）。
// サムネ表示（グリッド）はその場で再生するので、コントロール付きのまま。
test("#58 詳細表の動画サムネはインライン再生しない（controls 無し・最初のフレーム・クリックはビューア）", () => {
  const fn = render.match(/function videoThumb\([\s\S]*?\n\}/);
  assert.ok(fn, "videoThumb が render.ts に無い");
  const body = fn[0];
  assert.match(body, /function videoThumb\(src: string, inline = true\): HTMLElement/,
    "one helper, one flag: the caller says whether it wants a player");
  assert.match(body, /if \(inline\) vid\.controls = true;/,
    "controls only for the grid; the detail row just wants the still");
  assert.match(body, /vid\.preload = 'auto';/, "the first frame has to arrive for the poster (#74)");
  assert.doesNotMatch(body, /vid\.autoplay/, "nothing starts by itself");
  assert.match(body, /vid\.preload = 'none';/, "and it still reads nothing until hover/focus/click");
  assert.match(body, /wrap\.querySelector\('\.rv-vplay'\)\?\.remove\(\);/, "the triangle goes once the frame is there");
  assert.match(render, /if \(oneClick && video\) open\.classList\.add\('rv-vq'\);/, "the detail row's video stays pointer-transparent");
  assert.match(render, /oneClick \? 'click' : video \? 'dblclick' : 'click',/, "and a single click still opens the viewer");
});

// #58: 追加日は一覧の履歴行と同じ MM-DD HH:mm で、ファイル欄と各版行に。
test("#58 成果物ダイアログは追加日を出す（ファイル欄・版行）", () => {
  assert.match(store, /export function atText\(iso: string\): string \{[\s\S]{0,200}new Date\(iso\)/,
    "one formatter, in the browser's local time (not the server's UTC slice)");
  assert.match(render, /el\('div', 'dvd-at', '追加 ' \+ atText\(d\.createdAt\)\)/, "the deliverable rows use it");
  assert.match(render, /chips,\s*el\('div', 'dvd-at', '追加 ' \+ atText\(d\.createdAt\)\)/,
    "the shown deliverable's createdAt sits in the file section");
  assert.match(render, /row\.title = atText\(o\.createdAt\);/, "the row keeps the full text in the title");
  assert.match(render, /row\.append\(el\('span', 'dvd-at', atText\(o\.createdAt\)\)\);/, "and shows it small");
  assert.match(render, /row\.append\(el\('span', 'rv-ev-at', atText\(e\.at\)\)\);/,
    "the history row shares the formatter");
  assert.match(css, /\.dvd-at\{[^}]*var\(--muted\)/, "no new colour literal");
});

// #58: 版行を押すと表示対象が変わり、ファイル欄の下のプレビューがその版を描く。プレビューを
// 押すとビューアが開く（動画の再生・シークだけは動画自身に残す）。
test("#58 版行クリック → モーダル内プレビュー → クリックでビューア", () => {
  assert.match(render, /box\.append\(dvdSection\('ファイル'[\s\S]{0,260}?box\.append\(dvdPreview\(d\)\);/,
    "the preview sits right under ファイル, above 紐付け先");
  assert.match(render, /function dvdPreview\(d: Deliverable\): HTMLElement/);
  assert.ok(render.includes("pv.classList.add('no');"), "the un-showable kind gets the band, not the 16:9 box");
  assert.ok(render.includes("プレビューなし（押すとビューアで開く）"), "and the band still says what pressing it does");
  assert.match(render, /pv\.append\(mediaBox\(deliverableItems\(\[d\]\)\[0\], false\)\);/,
    "the viewer's own box, with autoplay off");
  assert.match(render, /const open = \(\): void => theViewer\(\)\.open\(deliverableItems\(\[d\]\), 0\);/,
    "one way in, shared by pointer and keyboard");
  assert.match(render, /const DVD_CTRL_BAND = 48;/, "the native control band is one named number");
  assert.match(render, /ev\.target instanceof HTMLVideoElement && ev\.clientY > ev\.target\.getBoundingClientRect\(\)\.bottom - DVD_CTRL_BAND\) return;/,
    "a click on the control band passes through; a click on the picture opens the viewer");
  assert.match(render, /pv\.setAttribute\('role', 'button'\);/,
    "a clickable div is a button for the keyboard too");
  assert.match(render, /row\.addEventListener\('click', \(\) => \{ if \(o\.id !== d\.id\) showDeliverableDialog\(view, s, o\); \}\);/,
    "the version row redraws the dialog, so the preview follows it");
  assert.ok(css.includes(".dvd-prev.no"), "the band is its own rule (height 64px), so the verdict stays above the fold");
  assert.match(css, /\.dvd-prev iframe\{pointer-events:none\}/, "a page must not swallow the click that opens the viewer");
  assert.match(css, /\.dvd-prev\{[^}]*cursor:zoom-in/, "the area says it can be enlarged");
});
// #59: 検索は rv-bar の 1 入力で、番号・タイトル・ref・種別・紐付け先カード名の部分一致。
// 詳細表・サムネ・左のカード一覧・孤立成果物のすべてに効き、判定フィルタと並びとは直交する。
test("#59 成果物検索は rv-bar にあり、番号・タイトル・ref・種別・カード名で絞る", () => {
  assert.match(store, /delivQuery: string;/, "the query lives in the store");
  assert.match(store, /delivVerdict: 'all', delivQuery: '',/, "a fresh store searches for nothing");
  assert.match(store, /export function delivMatches\(d: Deliverable, cardTitle: string \| null \| undefined, q: string\): boolean \{/,
    "one predicate for every surface");
  assert.match(store, /const hay = \[id, d\.title, d\.ref, base, d\.kind, cardTitle \?\? '', comment, verdict\];/,
    "id / title / ref / basename / kind / card title / comment / verdict all count");
  assert.match(render, /const delivQuery = el\('input', 'rv-q'\);[\s\S]{0,120}?delivQuery\.type = 'search';/,
    "a search box, not a text box");
  assert.match(render, /delivQuery\.placeholder = '成果物・カードを検索…';/);
  assert.match(render, /delivQuery\.addEventListener\('input', \(\) => h\.onDelivQuery\(delivQuery\.value\)\);/,
    "typing asks app.ts to store it");
  assert.match(render, /rvBar\.append\(delivQuery,/, "the box sits in the bar");
  assert.match(render, /s\.delivFilter, s\.delSort, s\.delivVerdict, s\.delivMode, s\.delivQuery,/,
    "the query is part of the redraw signature");
  assert.match(render, /const cards = reviewCards\(s\)\.filter\(c => delivShowsCard\(s, c, q\)\);/,
    "the left list and the table share one filtered set");
  assert.match(render, /function delivShowsCard\(s: Store, card: Card, q: string\): boolean \{[\s\S]{0,400}?archiveShown\(newest \? isArchivedDeliverable\(newest\) : false, s\.delivArchiveOnly\)[\s\S]{0,400}?linked\.some\(d => delivMatches\(d, card\.title, q\)\)/,
    "a card shows when its newest deliverable is not archived (or archive-only is on) and its title or one of its deliverables matches");
  assert.match(render, /\.filter\(g => !q \|\| g\.all\.some\(d => delivMatches\(d, cardTitleOf\(s, d\), q\)[\s\S]{0,120}?s\.attachments\.some\(a => a\.deliverableId === d\.id && a\.name\.toLowerCase\(\)\.includes\(q\)\)\)\)/,
    "an orphan bundle shows when any of its versions matches by text or attachment name");
  assert.match(render, /if \(s\.delivQuery\.trim\(\)\) return '検索語に合う成果物が無い'/, "the empty state names the search");
  assert.match(css, /\.rv-q\{[^}]*font-size/, "no new colour literal");
});

// #59: 検索語は kb.v2.ui に乗る（判定フィルタ・並びと同じ寿命）。入力中は要素を組み直さない。
test("#59 検索語は保存・復元され、入力中にフォーカスを失わない", () => {
  assert.match(app, /delivQuery: typeof o\.delivQuery === 'string' \? o\.delivQuery : '',/,
    "a broken value means the default, not an empty screen");
  assert.match(app, /delivFilter: s\.delivFilter, delivVerdict: s\.delivVerdict, delivQuery: s\.delivQuery,/,
    "saveUi writes it");
  assert.match(app, /store\.delivQuery = savedUi\.delivQuery;/, "restored at boot");
  assert.match(app, /onDelivQuery: text => \{\s*store\.delivQuery = text;\s*saveUi\(store\);[\s\S]{0,90}?render\(\);\s*\},/,
    "the same wiring as the label filter");
  assert.match(render, /if \(document\.activeElement !== view\.delivQuery\) view\.delivQuery\.value = s\.delivQuery;/,
    "the box's value is only written back when it is not focused");
});

// #73: 並び順のボタンだけ裸のテキストだった。隣の すべて/判定済/未判定 と同じ .rv-seg ピルに寄せる。
// 押下・表示語・保存は不変で、判定セグメントの色分けや .rv-mode の端丸処理には巻き込まない。
test("#73 並び順ボタンは rv-seg ピル（押下・表示語・保存は不変）", () => {
  assert.match(render, /const delivSort = el\('button', 'rv-seg del-sort'\);/, "the pill class, not the bare icon button");
  assert.doesNotMatch(render, /el\('button', 'ic del-sort'\)/, "the bare text button is gone");
  assert.match(render, /delivSort\.addEventListener\('click', \(\) => h\.onDelSort\(rvSort === 'old' \? 'new' : 'old'\)\);/, "the click still flips the direction");
  assert.match(render, /view\.delivSort\.textContent = s\.delSort === 'old' \? '旧→新' : '新→旧';/, "the label still follows the store");
  assert.match(render, /view\.delivSort\.setAttribute\('aria-pressed', String\(s\.delSort === 'old'\)\);/, "and still reports its state");
  // .rv-mode に入れると端丸処理、判定クラスを足すと色分けに巻き込まれる。並び順はそのどちらでもない。
  assert.match(render, /modeGroup\.append\(modeTable, modeThumb\);/, "the sort button stays outside .rv-mode");
  assert.doesNotMatch(render, /delivSort\.classList\.add\('on'\)/, "no verdict selection colour");
  assert.match(css, /\.rv-seg\{[^}]*border-radius:999px/, "the shape it borrows");
  assert.match(css, /\.rv-seg\{[^}]*var\(--line\)/, "and the border, so the heights match the neighbours");
  assert.match(css, /\.rv-seg\{min-height:30px;padding:0 8px;font-size:12px;white-space:nowrap\}/, "the compact mobile pill rule applies to it too");
});

// #98: 詳細表の列見出しクリックで列ソート。aria-sort と ▲/▼ を見出しに出し、全行（カード+孤立）が対象。
test("#98 詳細表の列見出しはボタンで、aria-sort と矢印を見出しに出す", () => {
  assert.match(render, /\{ col: 'title', label: '成果物' \}[\s\S]{0,400}\{ col: 'updated', label: '更新' \}/);
  assert.match(render, /const th = el\('th'\);\s*th\.setAttribute\('aria-sort', 'none'\);/);
  assert.match(render, /const btn = el\('button', 'rv-thbtn'\);/);
  assert.match(render, /const arrow = el\('span', 'rv-arrow'\);\s*btn\.append\(label, arrow\);/);
  assert.match(render, /btn\.addEventListener\('click', \(\) => h\.onDelCol\(col\)\);/);
  assert.match(render, /head\.th\.setAttribute\('aria-sort', on \? dir : 'none'\);/);
  assert.match(render, /head\.arrow\.textContent = on \? \(s\.delColDir === 'desc' \? '▼' : '▲'\) : '';/);
  assert.match(render, /sortReviewRows\(rows, s\.delCol, s\.delColDir\)/, "column sort applies to every row");
  assert.match(render, /\.\.\.cards\.map\(card => \(\{ \.\.\.cardSortRow\(s, card\), card \}\)\),\s*\.\.\.groups\.map\(group => \(\{ \.\.\.orphanSortRow\(group\), group \}\)\),/,
    "cards and orphan groups share the sortable row model");
  assert.match(render, /s\.delivQuery, s\.delCol, s\.delColDir, s\.delivArchiveOnly,/, "column sort is part of the redraw signature");
  assert.match(css, /\.rv-thbtn\{[^}]*border:0[^}]*background:transparent/);
  assert.match(css, /\.rv-thbtn:hover\{color:var\(--accent\)\}/);
  assert.match(css, /\.rv-arrow\{[^}]*font-size:9px[^}]*color:var\(--muted\)/);
});

// #74: 一度描いた頭フレームをポスターとして持ち、動画要素は描画から外す（生きている <video> の
// 本数がそのまま描画コストだった）。描けない動画は従来どおり video のまま = 壊さない。
test("#74 動画サムネはポスター常時表示 + 動画アンロード", () => {
  const thumb = render.match(/function videoThumb\([\s\S]*?\n\}/)?.[0];
  const shoot = render.match(/function shootPoster\([\s\S]*?\n\}/)?.[0];
  const play = render.match(/function playPoster\([\s\S]*?\n\}/)?.[0];
  assert.ok(thumb && shoot && play, "videoThumb / shootPoster / playPoster が render.ts に無い");
  assert.match(render, /const POSTERS = new Map<string, string>\(\);/, "one cache on the module, so a repaint keeps the poster");
  // 生成時: キャッシュがあれば video を作らず img だけ。生 URL はラッパーが持つ。
  assert.match(thumb, /wrap\.dataset\.src = src;/, "the raw URL rides on the wrapper, not on the video");
  assert.match(thumb, /const cached = POSTERS\.get\(src\);\s*if \(cached\) \{\s*wrap\.append\(posterImg\(cached\)\);/, "cache hit = no video element at all");
  assert.match(thumb, /if \(inline\) wrap\.addEventListener\('click', \(\) => playPoster\(wrap, src\)\);/, "the click handler sits on the wrapper, so swapping the child cannot kill it");
  assert.match(thumb, /for \(const ev of VLOAD_EVENTS\) wrap\.addEventListener\(ev, load\);/, "lazy load still waits for hover/focus/click");
  // 初回: 候補へシーク → seeked で 1 枚描く → dataURL を保存 → video を img に差し替え。
  assert.match(thumb, /vid\.addEventListener\('loadeddata',[\s\S]{0,800}posterCandidates\(vid\.duration\)/, "candidate times come from the duration");
  assert.match(thumb, /vid\.addEventListener\('seeked',[\s\S]{0,400}shootPoster\(vid, url\)/, "one frame, once");
  assert.match(shoot, /Math\.min\(320, vid\.videoWidth\)/, "the poster is capped in width");
  assert.match(shoot, /ctx\.drawImage\(vid, 0, 0, c\.width, c\.height\);/);
  assert.match(shoot, /c\.toDataURL\('image\/jpeg', 0\.7\)/);
  assert.match(shoot, /POSTERS\.set\(src, url\);/, "the poster is cached for the next paint");
  assert.match(shoot, /vid\.replaceWith\(posterImg\(url\)\);/, "and the video element leaves the DOM (unloaded)");
  assert.match(shoot, /catch \{\s*\/\* 描けない/, "a capture failure keeps the video (no broken thumb)");
  // ポスターを押したら即再生、終わっても最終フレームのまま残す（開いた動画はひらきっぱなし）。
  assert.match(play, /vid\.autoplay = true;/, "one click starts it");
  assert.doesNotMatch(play, /'ended'/, "ended must not swap the video back to the poster");
  assert.match(play, /still\.replaceWith\(vid\);/, "the poster is swapped out, not stacked");
  // 詳細側はポスターでも 1 クリックでビューア（capture の click はラッパーの外側）。
  assert.match(render, /oneClick \? 'click' : video \? 'dblclick' : 'click'/, "dblclick = viewer stays as it was");
  assert.match(render, /open\.append\(videoThumb\(src, !oneClick\)\);/, "the detail row still asks for the still");
});

// #75/#112: コメントは成果物自身の meta.userComment（版ごと）。保存経路は
// 孤立判定と同じ PATCH /api/deliverables/:project/:id の meta マージ。
test("#75 孤立成果物のコメントは meta.userComment に保存する（孤立行と詳細モーダル）", () => {
  assert.match(render, /function commentInput\(value: string, label: string, save: \(text: string\) => void\): HTMLInputElement \{/,
    "one input for both targets");
  assert.match(render, /input\.addEventListener\('keydown', \(ev\) => \{ if \(ev\.key === 'Enter'\) \{ ev\.preventDefault\(\); commit\(\); \} \}\);/,
    "Enter saves");
  assert.match(render, /input\.addEventListener\('blur', commit\);/, "and so does clicking outside");
  assert.match(render, /input\.dataset\.saved = value;/, "the committed value lives on the element");
  // カード行は最新版の userComment、成果物が無い行だけ body に戻す。
  assert.match(render, /function bodyInput\(view: View, card: Card, key: CardKey, d\?: Deliverable\): HTMLInputElement \{\s*if \(d\) return delivCommentInput\(view, d\);\s*return commentInput\(card\.body \?\? ''/,
    "cards with deliverables save userComment, cards with none fall back to body");
  assert.match(render, /function newestLinked\(s: Store, card: Card\): Deliverable \| undefined \{[\s\S]{0,160}return linked\[0\];/,
    "the row's newest version owns the comment");
  // 成果物は版ごとの meta.userComment。
  assert.match(render, /function delivCommentInput\(view: View, d: Deliverable\): HTMLInputElement \{[\s\S]{0,160}String\(d\.meta\?\.userComment \?\? ''\)/,
    "the shown value is meta.userComment");
  assert.match(render, /text => view\.h\.onDeliverableComment\(d\.id, text\)/, "and the save goes to the deliverable handler");
  // 詳細の孤立行 + モーダル + サムネの孤立セル（#88 でサムネにも付けた）。
  assert.match(render, /const cmInput = delivCommentInput\(view, d\);[\s\S]{0,400}?const cm = el\('td'\);\s*cm\.append\(cmInput\);/, "the orphan row gets the box");
  assert.match(render, /box\.append\(dvdSection\('コメント', delivCommentInput\(view, d\)\)\);/, "the dialog edits the selected version's userComment");
  assert.match(render, /verdictSegs\(deliverableVerdictOf\(d\), verdictGate\(view, cm, v => view\.h\.onDeliverableVerdict/, "the thumb cell keeps its verdict and gets the comment box too");
  assert.match(render, /rv-tc orphan[\s\S]{0,900}delivCommentInput/, "the orphan thumb has a comment box");
  // 保存は同じ deliverable PATCH に meta を丸ごと差し替えて載せる。
  assert.match(app, /onDeliverableComment: \(deliverableId, comment\) => \{ void doDeliverableComment\(deliverableId, comment\); \},/);
  assert.match(app, /async function doDeliverableComment\(deliverableId: number, comment: string\): Promise<void> \{/);
  assert.match(app, /const meta = \{ \.\.\.\(d\.meta \?\? \{\}\), userComment: comment \};\s*d\.meta = meta;[\s\S]{0,120}?await updateDeliverable\(project, deliverableId, \{ meta \}\);/,
    "the same PATCH as the orphan verdict, only the key differs (optimistic write first, #111)");
  assert.match(app, /if \(String\(d\.meta\?\.userComment \?\? ''\) === comment\) return;/, "an unchanged value does not bump the version");
});

// #76: 判定を押す（とその SSE エコーが返る）たびに成果物ビュー全体を作り直すと、サムネがちらつき、
// 動画の再生位置と打ちかけの入力が飛ぶ。作り直す理由を「安いキー」に絞り、判定とコメントは
// 差分同期だけで追いつかせる。
test("#76 安いキーは判定とコメントを含めない（判定フィルタ中とクエリ中だけ戻す）", () => {
  const key = render.slice(render.indexOf("function cheapKeyOf"), render.indexOf("function paintComment"));
  assert.ok(key.length > 0, "cheapKeyOf が render.ts に無い");
  assert.match(key, /const withVerdict = s\.delivVerdict !== 'all' \|\| withQuery;/,
    "the verdict filter and an active query decide whether the verdict is part of the shape");
  for (const field of ["s.projectId", "s.delivFilter", "s.delSort", "s.delivVerdict", "s.delivMode", "s.delivQuery"]) {
    assert.ok(key.includes(field), field + " は骨格（変われば組み直す）");
  }
  assert.match(key, /cards\.map\(c => \[c\.id, c\.title, c\.columnId, c\.ref \?\? '',/,
    "the card's identity, title, column and ref");
  assert.match(key, /\(c\.labels \?\? \[\]\)\.filter\(l => !VERDICTS\.some\(v => v\.label === l\)\)/,
    "the card verdict is one of the labels: it is stripped out");
  assert.match(key, /withVerdict \? verdictOf\(c\) : ''/, "only a verdict filter puts it back (rows enter and leave)");
  assert.match(key, /withVerdict \? String\(d\.meta\?\.verdict \?\? ''\) : ''/, "same for the orphan's own meta.verdict");
  assert.doesNotMatch(key, /\.body|meta\?\.comment/, "card bodies never rebuild the grid — they are synced in place");
  assert.match(key, /const withQuery = s\.delivQuery\.trim\(\) !== '';/, "comments and attachment names only join the key while a query is active");
});

test("#76 同じ安いキーなら組み直さず、セグメント・点・件数・入力だけを同期する", () => {
  const body = render.slice(render.indexOf("function renderReview(view"), render.indexOf("function cheapKeyOf"));
  // ガードは全量ビルドより前: 同じキーは同期して返す。
  assert.match(render, /if \(view\.delivSig === key\) \{ syncReview\(view, s, cards\); return; \}/);
  assert.ok(body.indexOf("syncReview(view, s, cards)") < body.indexOf("renderReviewCards(view, s, cards, filter)"),
    "nothing is rebuilt when the shape is the same");
  assert.match(body, /view\.delivSig = key;/, "a changed key is stored, so the next poll can take the cheap path");
  // 同期はビルドと同じ部品を通る（見た目の書き手を 2 人にしない）。
  assert.match(render, /function paintSeg\(b: HTMLButtonElement, v: \{ label: Verdict; text: string \}, on: boolean\): void/);
  assert.match(render, /paintSeg\(b, v, active === v\.label\);/, "the builder paints through paintSeg");
  assert.match(render, /const b = segs\[i\]; if \(b\) paintSeg\(b, v, active === v\.label\);/,
    "the sync repaints the same buttons, in VERDICTS order");
  assert.equal((render.match(/paintSeg\(/g) ?? []).length, 3, "paintSeg is the only writer of a segment's look");
  assert.match(render, /function syncSegs\(host: Element \| null, active: Verdict \| null\): void \{/);
  assert.match(render, /function paintDot\(dot: Element, v: Verdict \| null\): void \{/);
  assert.match(render, /const dot = el\('span', 'rv-dot'\);\n\s+paintDot\(dot, verdict\);/, "the build and the sync share the dot painter");
  assert.match(render, /function paintCount\(view: View, s: Store, cards: Card\[\], filter: string\): void \{/,
    "件数と内訳も 1 箇所");
  assert.match(render, /function renderReviewCards\(view: View, s: Store, cards: Card\[\], filter: string\): void \{\n  paintCount\(view, s, cards, filter\);/,
    "the full build calls the same counter");
  // 入力中は触らない: 打っている 1 文字を壊さない。
  assert.match(render, /if \(!input \|\| input === document\.activeElement \|\| input\.value === value\) return;/);
  assert.match(render, /input\.dataset\.saved = value;/, "the synced value counts as saved, so blur does not PATCH it again");
  // 同期先は data 属性（カード id / 成果物 id）。
  assert.match(render, /view\.deliv\.querySelectorAll<HTMLElement>\('\[data-key\], \[data-did\]'\)/);
  assert.match(render, /tr\.dataset\.did = String\(d\.id\);/, "the orphan row can be found again");
  assert.match(render, /cell\.dataset\.did = String\(d\.id\);/, "and so can the orphan thumb cell");
  assert.match(render, /dl\.dataset\.did = String\(d\.id\);/, "the open dialog knows its subject");
  assert.match(render, /if \(ver && card\) ver\.textContent = 'v' \+ card\.version;/, "the 更新 column follows the save");
  // イベントはドロワーで本体レンダーから描く（成果物タブのガードの外）。
  assert.doesNotMatch(body, /renderReviewEvents/);
  assert.ok(render.indexOf("renderEvents(view, s)") > render.indexOf("export function renderView"),
    "the drawer is refreshed by the normal render path");
  assert.match(render, /if \(view\.evSig === sig\) return;/);
  // holdRender / scroll 保持はそのまま: 保留の解除は render() を通るので、このガードも効く。
  assert.match(app, /if \(holdRender\(\)\) \{ renderPending = true; return; \}/);
  assert.match(app, /keep\.forEach\(\(n, i\) => \{ if \(n\.scrollTop !== tops\[i\]\) n\.scrollTop = tops\[i\]; \}\);/);
});

// 値で確かめる側: 判定とコメントだけが違う 2 つのストアは、同じ安いキーを返さなければならない
// （違えば毎クリックで作り直しに戻る）。判定フィルタ中は逆に、判定がキーに乗る。
test("#76 安いキーの値: 判定/コメントでは変わらず、判定フィルタ中と構成変化では変わる", () => {
  const src = grab("cheapKeyOf").replace(/: Store|: Card\[\]|: string/g, "");
  const labels = ["pass", "retake", "final", "abort"];
  const verdictOfCard = c => (c.labels ?? []).find(l => labels.includes(l)) ?? null;
  const keyOf = new Function("verdictOf", "VERDICTS", "isArchivedDeliverable", src + "\nreturn cheapKeyOf;")(
    verdictOfCard,
    labels.map(label => ({ label, text: label })),
    d => d.meta?.archived === true,
  );
  const base = {
    projectId: "p", delivFilter: "", delSort: "new", delivVerdict: "all",
    delivMode: "thumb", delivQuery: "", delivArchiveOnly: false, cards: {}, deliverables: [], attachments: [],
  };
  const card = { id: 1, title: "t", columnId: "c", ref: "a.md", labels: ["review:x", "pass"], version: 3, body: "前" };
  const judged = { ...card, labels: ["review:x", "retake"], version: 4, body: "後" };
  assert.equal(keyOf(base, [card]), keyOf(base, [judged]),
    "verdict, version and comment are not part of the shape");

  const d = { id: 7, cardId: 1, kind: "md", ref: "a.md", title: "t", meta: { verdict: "pass", comment: "x" } };
  const d2 = { ...d, meta: { verdict: "retake", comment: "y" } };
  assert.equal(keyOf({ ...base, deliverables: [d] }, []), keyOf({ ...base, deliverables: [d2] }, []),
    "the orphan verdict and comment are synced, not rebuilt while the archive set is unchanged");
  // 明示アーカイブ（meta.archived）の変化は行が入れ替わるのでキーに乗る（#85）。
  const d3 = { ...d, meta: { ...d.meta, archived: true } };
  assert.notEqual(keyOf({ ...base, deliverables: [d] }, []), keyOf({ ...base, deliverables: [d3] }, []),
    "an explicit archive change rebuilds the rows");
  const dFinal = { ...d, meta: { verdict: "final", comment: "z" } };
  assert.equal(keyOf({ ...base, deliverables: [d] }, []), keyOf({ ...base, deliverables: [dFinal] }, []),
    "verdict changes alone do not alter the archive set");

  // 判定フィルタが判定を見る時は、行が入退場するのでキーに乗る。
  assert.notEqual(keyOf({ ...base, delivVerdict: "judged" }, [card]), keyOf({ ...base, delivVerdict: "judged" }, [judged]),
    "with a verdict filter the verdict is part of the shape");
  assert.notEqual(keyOf(base, [card]), keyOf(base, [judged, card]), "a new row is a new shape");
  assert.notEqual(keyOf(base, [card]), keyOf({ ...base, delivQuery: "x" }, [card]), "the search box is a new shape");
  assert.notEqual(keyOf(base, [card]), keyOf({ ...base, delivMode: "table" }, [card]), "so is the display mode");

  // クエリ中はコメントと添付名が行の出し分けに効くのでキーに乗る。空欄なら乗らない。
  const dc1 = { ...d, meta: { verdict: "pass", userComment: "明るく" } };
  const dc2 = { ...d, meta: { verdict: "pass", userComment: "暗く" } };
  assert.equal(keyOf({ ...base, deliverables: [dc1] }, []), keyOf({ ...base, deliverables: [dc2] }, []),
    "without a query the comment stays out of the shape");
  assert.notEqual(keyOf({ ...base, delivQuery: "a", deliverables: [dc1] }, []), keyOf({ ...base, delivQuery: "a", deliverables: [dc2] }, []),
    "with a query the comment decides which rows show");
  const att = name => ({ projectId: "p", id: 1, cardId: 1, deliverableId: null, name, mime: "image/png", size: 1, createdAt: "", src: "" });
  assert.equal(keyOf({ ...base, attachments: [att("a.png")], deliverables: [d] }, []),
    keyOf({ ...base, attachments: [att("b.png")], deliverables: [d] }, []),
    "without a query attachment names stay out of the shape");
  assert.notEqual(keyOf({ ...base, delivQuery: "a", attachments: [att("a.png")], deliverables: [d] }, []),
    keyOf({ ...base, delivQuery: "a", attachments: [att("b.png")], deliverables: [d] }, []),
    "with a query attachment names decide which rows show");
  assert.notEqual(keyOf({ ...base, delivQuery: "通過", deliverables: [d] }, []),
    keyOf({ ...base, delivQuery: "通過", deliverables: [d2] }, []),
    "with a query the verdict decides which orphan rows show");
});

// #81: 黒フレームを避けるため複数候補の平均輝度を測り、最初の明るいフレームを採用する。
test("#81 動画ポスターは複数候補の平均輝度で黒フレームを避ける", () => {
  assert.match(viewer, /export function posterCandidates\(dur: number\): number\[\] \{/);
  assert.match(viewer, /const raw = \[dur \* 0\.1, 0\.3, dur \* 0\.5, Math\.min\(dur \* 0\.9, dur - 0\.05\)\];/);
  assert.match(viewer, /export function meanLuma\(data: ArrayLike<number>\): number \{/);
  assert.match(render, /function frameLuma\(vid: HTMLVideoElement\): number \| null \{/);
  assert.match(render, /c\.width = 32; c\.height = 18;/);
  assert.match(render, /ctx\.drawImage\(vid, 0, 0, c\.width, c\.height\);/);
  assert.match(render, /ctx\.getImageData\(0, 0, c\.width, c\.height\)\.data/);
  assert.match(render, /return meanLuma\(/);
  assert.match(render, /const times = posterCandidates\(vid\.duration\);/);
  assert.match(render, /if \(!times\.length\) \{\s*shootPoster\(vid, url\);/, "unknown duration keeps the old behavior");
  assert.match(render, /if \(luma === null \|\| luma > 14 \|\| last\)/, "skip dark frames; keep the last candidate as fallback");
  assert.ok(render.includes("tryNext();"), "move to the next candidate only when the frame is too dark");
  assert.match(render, /vid\.currentTime = t;/, "seek to the candidate time");
});

// #83: モバイルの成果物詳細行はサムネ・余白・メタを詰め、タイトルは 1 行省略 + title 全文。
test("#83 モバイル詳細行の密度（padding / サムネ / 1行タイトル / メタ）", () => {
  const from = css.indexOf('@media (max-width:900px)');
  const block = css.slice(from, css.indexOf('@media (max-width:600px)', from));
  assert.ok(from > 0 && block.length > 0, "900px のブロックがある");
  assert.match(block, /\.rv-table tr\{padding:3px 10px/, "詳細行の縦 padding は 3px");
  assert.match(block, /\.rv-table \.rv-thumb\{width:52px;height:36px;min-height:36px/, "モバイルのサムネは 52×36px");
  assert.match(block, /\.rv-row \.rv-deliv\{[^}]*min-height:36px/, "サムネ列の下限は 36px");
  assert.match(block, /\.rv-table tr\.rv-row\{[^}]*gap:2px 8px[^}]*min-height:44px/, "行間は縦 2px、行の下限は 44px");
  assert.match(block, /\.rv-row \.rv-what \.rv-title\{[^}]*white-space:nowrap;overflow:hidden;text-overflow:ellipsis/, "タイトルは 1 行省略");
  assert.match(block, /\.rv-row \.rv-what \.rv-title\.rv-topen\{min-height:0;line-height:1\.35;padding:2px 0\}/, "タイトルは約 24px の 1 行に詰める");
  assert.match(block, /\.rv-row \.rv-verdict \.rv-seg\{min-height:32px;margin:0 4px 0 0\}/, "詳細行の判定ピルは 32px");
  assert.match(block, /\.rv-row \.rv-cm input\{min-height:32px;padding:0 8px\}/, "詳細行のコメント入力は 32px");
  assert.match(block, /\.rv-row \.rv-what \.chip\{[^}]*font-size:11px/, "メタは 11px の 1 行");
  assert.match(block, /\.rv-row \.rv-upd\{[^}]*font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis/, "更新メタも 11px で省略可能");
  assert.match(render, /open\.title = text;/, "タイトルボタンの title 属性に全文");
  assert.match(render, /div\.title = text;/, "成果物なしのタイトルにも全文");
});


// #92/#96: イベントは全種を新しい順（loop.tick だけ防御で除外）に最大100件、通知と同じサイドバーのタブで見る。
test("イベントドロワーは loop.tick を出さず、card 以外も出し、サイドバーのタブで開閉する", () => {
  assert.match(render, /\.filter\(e => e\.kind !== 'loop\.tick'\)/, "loop.tick is dropped defensively");
  assert.match(render, /\.slice\(0, 100\)/, "up to 100 newest events");
  assert.doesNotMatch(render, /renderEvents[\s\S]{0,400}entityType === 'card'/, "no entityType narrows the drawer");
  assert.match(render, /const side = el\('aside', 'panel pane side'\);/, "notifications and events share one drawer");
  assert.match(render, /const sideTabNotif = el\('button', 'side-tab on', '通知'\);/, "the notifications tab");
  assert.match(render, /const sideTabEvents = el\('button', 'side-tab', 'イベント'\);/, "the events tab");
  assert.match(render, /sideTabNotif\.addEventListener\('click', \(\) => h\.onSideTab\('notifications'\)\);/);
  assert.match(render, /sideTabEvents\.addEventListener\('click', \(\) => h\.onSideTab\('events'\)\);/);
  assert.match(render, /if \(s\.pane !== 'events'\) return;/, "closed tab does not draw");
  assert.doesNotMatch(render, /onToggleEvents|const evPane|const evBtn = el\('button', 'toggle', 'イベント'\)/);
  // entityId に '#' が無いイベント（loop 等）は cid を出さない。
  assert.match(render, /if \(e\.entityId\.includes\('#'\)\) \{[\s\S]{0,120}el\('span', 'cid'/);
});

// #96: 成果物の削除ボタン・サイドバー統合・控えめな開閉ボタン・並び順ピルの位置揃え。
test("#96 成果物の削除・サイドバー統合・控えめな開閉アイコンボタン", () => {
  assert.match(render, /function deleteButton\(view: View, d: Deliverable, close\?: \(\) => void\): HTMLButtonElement \{\s*const b = el\('button', 'rv-arch rv-delr', '削除'\);/,
    "one delete pill next to archive");
  assert.match(render, /if \(!window\.confirm\(\x60成果物 #\$\{d\.id\} を削除する？\x60\)\) return;\s*close\?\.\(\);\s*view\.h\.onDeleteDeliverable\(d\.projectId, d\.id\);/,
    "confirm, then the existing handler");
  assert.match(render, /what\.append\(archiveButton\(view, d\), deleteButton\(view, d\)\);/, "orphan row has delete next to archive");
  assert.match(render, /acts\.append\(archive, deleteButton\(view, d, \(\) => dl\.close\(\)\)\);/, "dialog closes then deletes");
  assert.match(render, /box\.append\(dvdSection\('アーカイブ', acts\)\);/, "dialog archive section holds both buttons");
  assert.doesNotMatch(render, /const evBtn = el\('button', 'toggle', 'イベント'\);/, "the events text button is gone");
  assert.doesNotMatch(render, /const notifBtn = el\('button', 'toggle notif', '通知'\);/, "the notifications text button is gone");
  assert.match(render, /const sideBtn = el\('button', 'toggle sidebtn icap'\);/, "one icon sidebar toggle (with caption)");
  assert.match(render, /sideBtn\.title = '通知とイベント';/);
  assert.match(render, /sideBtn\.setAttribute\('aria-label', '通知とイベント'\);/);
  assert.match(render, /const bellWrap = el\('span', 'bi'\);\s*\n\s*bellWrap\.append\(bell, notifBadge\);\s*\n\s*sideBtn\.append\(bellWrap, el\('span', 'bl', '通知'\)\);/, "bell SVG + unread badge + caption");
  assert.match(render, /const bell = svgEl\('svg', 'sb-bell'\);/, "the bell is drawn as SVG (no emoji glyph in the system font)");
  assert.match(render, /view\.sideBtn\.title = total \? label : '通知はない';/);
  assert.match(render, /view\.sideBtn\.setAttribute\('aria-label', label\);/);
  assert.match(render, /tools\.append\(newForm, focusBtn, staleWrap, sep\(\),\s*boardBtn, graphBtn, ganttBtn, delivBtn\);/);
  assert.match(render, /top\.append\(brand, pick, searchWrap, overviewBtn, el\('div', 'grow'\), spin, sideBtn, themeBtn, densityBtn, tools\);/);
  assert.match(css, /\.sidebtn\{[^}]*background:transparent;border-color:transparent;color:var\(--muted\)/, "quiet icon button");
  assert.match(css, /\.sidebtn:hover\{/);
  assert.match(css, /\.sidebtn\.on\{/);
  assert.match(css, /\.side-tabs\{display:inline-flex;gap:4px\}/);
  assert.match(css, /\.side-tab\{[^}]*\}/);
  assert.match(css, /\.side-tab\.on\{[^}]*\}/);
  assert.match(css, /\.rv-bar > \.rv-seg\{margin:0\}/, "bar pills align vertically with .rv-mode pills");
  assert.doesNotMatch(css, /\.sidebtn\{[^}]*#[0-9a-fA-F]{3,8}/, "tokens only");
});

// #95: アーカイブ済みの成果物は、表の行・サムネセル・モーダルの 3 箇所で見分けがつく。
test("#95 アーカイブ済みはチップと弱めのサムネで識別できる", () => {
  assert.match(render, /function archivedChip\(\): HTMLElement \{\s*return el\('span', 'rv-archchip', 'アーカイブ済み'\);\s*\}/,
    "one chip builder for all three places");
  // 表: 孤立行は代表（最新）がアーカイブ済みなら出す。
  assert.match(render, /const what = el\('td', 'rv-what'\);\s*what\.append\(titleButton\(view, d\.title, s, d\)\);\s*if \(isArchivedDeliverable\(d\)\) what\.append\(archivedChip\(\)\);/,
    "the orphan row shows the chip next to the title");
  // 表: カード行は linked の最新がアーカイブ済みなら出す。
  assert.match(render, /td\.append\(titleButton\(view, card\.title, s, linked\[0\]\)\);\s*if \(archivedLinked\(linked\)\) td\.append\(archivedChip\(\)\);/,
    "the card row checks the newest linked deliverable");
  // サムネ: カードセルと孤立セルの両方が archived class + バッジを持つ。
  assert.match(render, /if \(archivedLinked\(linked\)\) \{ cell\.classList\.add\('archived'\); cell\.append\(archivedChip\(\)\); \}/,
    "the card thumb cell carries the archived class and badge");
  assert.match(render, /function archivedLinked\(list: Deliverable\[\]\): boolean \{[\s\S]{0,120}?reduce\(\(a, b\) => \(b\.id > a\.id \? b : a\)\)\);/,
    "the shared check uses the newest linked deliverable");
  assert.match(render, /const cell = el\('div', 'rv-tc orphan' \+ \(isArchivedDeliverable\(d\) \? ' archived' : ''\)\);/,
    "the orphan thumb cell carries the archived class");
  assert.match(render, /if \(isArchivedDeliverable\(d\)\) cell\.append\(archivedChip\(\)\);/,
    "the orphan thumb cell shows the badge");
  // モーダル: ファイル欄のチップに、アーカイブ済みなら 1 枚足す。
  assert.match(render, /chips\.append\(el\('span', 'chip kind', d\.kind\), el\('span', 'chip cid dcid', '成果物#' \+ d\.id\)\);\s*if \(isArchivedDeliverable\(d\)\) chips\.append\(archivedChip\(\)\);/,
    "the dialog shows the chip only when archived");
  // CSS: チップはトークンだけで色付け、archived セルは opacity で弱める。
  assert.match(css, /\.rv-archchip\{[^}]*var\(--[a-z-]+\)[^}]*\}/,
    "the chip uses theme tokens only");
  assert.match(css, /\.rv-tc\.archived\{opacity:0\.6\}/, "archived thumbnails are dimmed");
});

test("#104 要修正・中止はコメントを書いてから押せる（空ならコメント欄へ促す）", () => {
  assert.match(store, /export function needsComment\(v: Verdict \| null\): boolean \{\s*return v === 'retake' \|\| v === 'abort';/,
    "only retake and abort need a reason");
  assert.match(render, /function verdictGate\(view: View, input: HTMLInputElement, pick: \(v: Verdict \| null\) => void\): \(v: Verdict \| null\) => void/);
  assert.match(render, /if \(needsComment\(v\) && !input\.value\.trim\(\)\) \{[\s\S]{0,120}?input\.focus\(\);[\s\S]{0,120}?input\.classList\.add\('need-cm'\);/,
    "an empty comment blocks the verdict and focuses the box");
  assert.match(render, /verdictSegs\(verdictOf\(card\), verdictGate\(view, cm, v => view\.h\.onVerdict\(key, v\)\)\)\)/,
    "the card cell gates its segments");
  assert.match(render, /verdictSegs\(deliverableVerdictOf\(d\), verdictGate\(view, cm, v => view\.h\.onDeliverableVerdict\(d\.id, v\)\)\)\)/,
    "the orphan cell gates its segments too");
  assert.match(render, /input\.addEventListener\('input', \(\) => input\.classList\.remove\('need-cm'\)\);/,
    "typing clears the prompt");
  assert.match(css, /\.rv-body\.need-cm\{/, "the prompt has a visible style");
});

test("#111 コメントを書いてすぐ判定を押しても、欄が消されず判定が入る（楽観書き込み）", () => {
  // 再現: blur の commit → withPending の即時描画が古い store 値で欄を戻し、
  // 同じクリックの verdictGate が空と誤認して「コメントを書いてから」になる。
  assert.match(app, /cur\.card\.body = body;\s*await doSave\(key, \{ body \}\);/,
    "doComment writes the store before the request so the pending render keeps the text");
  assert.match(app, /const meta = \{ \.\.\.\(d\.meta \?\? \{\}\), userComment: comment \};\s*d\.meta = meta;/,
    "doDeliverableComment writes meta before the request (verdict PATCH carries it too)");
});

test("#105 成果物なしは未判定フィルタに出さない（判定対象がない）", () => {
  assert.match(store, /\.filter\(c => s\.delivVerdict !== 'unjudged' \|\| hasDeliv\.has\(c\.id\)\)/,
    "cards without deliverables stay out of the unjudged filter");
});

// #110 + #113: ヘッダーのメニューはアイコン＋常時ミニ caption。ホバーと読み上げは title / aria-label。
test("#110 ヘッダーのメニューはアイコン、#113 で常時ミニ caption を添える", () => {
  // アイコン＋短いキャプション（#113 の折衷）。文字だけのボタンには戻さない。
  assert.match(render, /const focusBtn = iconBtn\('toggle', '◎', 'フォーカス'\);/);
  assert.match(render, /const boardBtn = iconBtn\('toggle', '▦', '板'\);/);
  assert.match(render, /const overviewBtn = iconBtn\('toggle', '⊞', '全体'\);/);
  assert.match(render, /const graphBtn = iconBtn\('toggle', '⌘', '依存'\);/);
  assert.match(render, /const ganttBtn = iconBtn\('toggle', '▤', '時間'\);/);
  assert.match(render, /const delivBtn = iconBtn\('toggle', '▣', '成果物'\);/);
  assert.match(render, /const searchAllBtn = iconBtn\('toggle searchall', '★', '全板'\);/);
  assert.match(render, /const themeBtn = iconBtn\('toggle theme', '◐', 'テーマ'\);/);
  assert.match(render, /const densityBtn = iconBtn\('toggle density', '≡', '密度'\);/);
  assert.match(render, /const newBtn = iconBtn\('', '＋', '作成'\);/);
  assert.match(render, /function iconBtn\(cls: string, glyph: string, cap: string\): HTMLButtonElement \{/);
  assert.match(render, /b\.append\(el\('span', 'bi', glyph\), el\('span', 'bl', cap\)\);/);
  assert.doesNotMatch(render, /'toggle', 'フォーカス'/, "the word label is gone from the button");
  assert.doesNotMatch(render, /'toggle', '依存マップ'/, "the word label is gone from the button");
  // キャプションの寸法（常時表示・モバイルはもっと小さい）。
  assert.match(css, /\.bl\{display:block;margin-top:1px;font-size:9px;[^}]*color:var\(--muted\);white-space:nowrap\}/);
  assert.match(css, /button\.icap\{display:inline-flex;flex-direction:column;[^}]*\}/);
  assert.match(css, /@media \(max-width:900px\)[\s\S]*?\.bl\{font-size:8px\}/);
  assert.match(css, /@media \(max-width:600px\)[\s\S]*?\.bl\{font-size:7\.5px\}/);
  // ホバーの言葉と読み上げ名はどれも付いている。
  for (const label of ["板", "全体", "依存マップ", "時間", "成果物", "フォーカス", "全板", "テーマ切替", "密度切替", "作成"]) {
    assert.match(render, new RegExp(`setAttribute\\('aria-label', '${label}'\\)`), `${label} の aria-label`);
  }
  assert.match(render, /themeBtn\.title = light \? 'テーマ: 明 → 暗/, "theme tells its current state in title");
  assert.match(render, /densityBtn\.title = compact \? '密度: コンパクト → 標準/);
  assert.match(render, /focusBtn\.title = 'フォーカス: /);
});
