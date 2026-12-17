// UI 監査の 14 点 (#60 P0 / #61 P1 / #62 P2) を、描画コードとスタイルに何が書かれているかで判定する。
// 構造（DOM）を作る側は静的断言、純関数は単体で見る —— 見た目は実ブラウザでマダムが確認する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const at = (p) => readFileSync(new URL("../../web/src/" + p, import.meta.url), "utf8");
const render = at("render.ts");
const css = at("styles.css");
const app = at("app.ts");
const detail = at("detail.ts");
const viewer = at("viewer.ts");
const store = at("store.ts");

test("#60-1 左列の見出しが縦に折れない: 列に最小幅 220px、見出しは nowrap", () => {
  assert.match(css, /\.rv\{[^}]*grid-template-columns:minmax\(220px,230px\)/);
  assert.match(css, /\.rv-h h2\{[^}]*white-space:nowrap/);
});

test("#60-2 390px のヘッダー: ツールバーは横スクロール 1 行、入力は潰れない", () => {
  const mobile = css.slice(css.indexOf("@media (max-width:640px)"));
  assert.ok(mobile.includes(".tools{flex-wrap:nowrap;overflow-x:auto"), "the tools row scrolls instead of stacking");
  assert.ok(mobile.includes(".tools .newproj input{width:auto;flex:1 1 90px;min-width:0}"), "the new-project field keeps a floor");
  assert.ok(mobile.includes(".tools .stale-days{width:3.2em}"), "the stale-days field stops being a monster");
  assert.ok(mobile.includes(".tools button,.tools .toggle,.tools .status,.tools .pick{white-space:nowrap}"), "labels do not break mid-word");
  assert.ok(mobile.includes(".top .search{min-width:0;flex:1 1 auto}"), "the search box shrinks instead of overflowing");
});

test("#60-3 依存マップのノード名は 2 行 + 全文、凡例が矢印の向きを説明する", () => {
  assert.ok(render.includes("function wrapNodeTitle(title: string): string[] {"));
  assert.ok(render.includes("for (const [i, line] of lines.entries()) {"), "two text nodes, not one truncated line");
  assert.ok(render.includes("title.slice(0, 13)"), "13 chars is one line in a 190px node");
  assert.ok(render.includes("g.append(rect, idText, ...titleEls, tip);"), "titles paint above the rect, full title stays as the tooltip");
  assert.ok(render.includes("矢印の先＝ブロックされるカード"), "the legend says which end is blocked");
});

test("#60-5 プレビューできない種別は 64px の帯に畳む", () => {
  assert.ok(render.includes("pv.classList.add('no');"));
  assert.match(css, /\.dvd-prev\.no\{[^}]*height:64px/);
});

test("#61-6 全面ビューに入るときは通知ペインを閉じる", () => {
  assert.ok(app.includes("onToggleFocus: () => { store.focus = !store.focus; if (store.focus) store.pane = 'none'; render(); },"));
  assert.ok(app.includes("if (store.graph) { store.overview = false; store.gantt = false; store.pane = 'none'; }"));
  assert.ok(app.includes("if (store.gantt) { store.overview = false; store.graph = false; store.pane = 'none'; }"), "gantt already closed it, keep it closed");
});

test("#61-7 サムネサイズはサムネ表示のときだけ、現在値は px の文字でも出る", () => {
  assert.ok(render.includes("view.delivThumbWrap.hidden = !thumbs;"));
  assert.ok(render.includes("const delivThumbVal = el('span', 'rv-tw-v'"));
  assert.ok(render.includes("delivThumbVal.textContent = delivThumb.valueAsNumber + 'px';"), "the slider keeps working and shows its value");
  assert.match(css, /\.rv-tw-wrap\{display:inline-flex/);
});

test("#61-8 移動ボタンはデスクトップでは hover / focus-within でだけ出る", () => {
  assert.match(css, /@media \(hover:hover\) and \(pointer:fine\)\{/);
  assert.match(css, /\.card:hover \.moves,\.card:focus-within \.moves\{opacity:1\}/);
  assert.ok(!/\.card \.moves\{[^}]*visibility:hidden/.test(css), "opacity, not visibility: a Tab must still reach the buttons");
});

test("#61-9 優先度は実範囲とヒント、期限は ISO テキスト + カレンダーボタン", () => {
  assert.ok(detail.includes("prio.min = '-99';"));
  assert.ok(detail.includes("prio.max = '99';"));
  assert.ok(detail.includes("大きいほど前、0=通常"));
  assert.ok(detail.includes("due.type = 'text';"));
  assert.ok(detail.includes("due.placeholder = 'YYYY-MM-DD';"));
  assert.ok(detail.includes("duePick.showPicker();"), "the calendar is a button, not the field's own locale order");
  assert.ok(detail.includes("duePick.addEventListener('change', () => { if (duePick.value) due.value = duePick.value; });"));
  assert.ok(detail.includes("due: due.value.trim() || null,"), "the value on the wire is still an ISO string");
});

test("#61-10 総合管理の統計はラベルと値が 1 つのチップに入る", () => {
  assert.ok(render.includes("cell.append(el('span', 'ov-c-n', st.label), el('span', 'ov-c-v', String(st.value)));"));
  assert.match(css, /\.ov-c\{[^}]*border-radius:999px/);
});

test("#62-11 優先度 0 の p0 は描かない（0 以外は従来どおり）", () => {
  assert.ok(render.includes("prio.hidden = card.priority === 0;"));
  assert.ok(render.includes("prioEl.hidden = card.priority === 0;"), "the focus row agrees with the board");
});

test("#62-12 検索のヒントは実際に効くキーだけ", () => {
  assert.ok(render.includes("↑↓ 移動 · Enter 開く · Esc 閉じる"));
  assert.ok(render.includes("if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')"));
  assert.ok(render.includes("const on = qres.querySelector<HTMLElement>('.q-hit.on');"), "Enter opens the cursor row");
  assert.ok(render.includes("on.click();"));
});

test("#62-13 プレビューできない種別のビューアは帯に畳む", () => {
  assert.ok(viewer.includes("dlg.classList.toggle('compact', kindOf(item.name, item.mime) === 'other');"));
  assert.ok(viewer.includes("el('div', 'v-other-meta')"));
  assert.ok(viewer.includes("open.textContent = '別タブで開く';"));
  assert.ok(viewer.includes("dl.textContent = 'ダウンロード';"));
  assert.match(css, /\.viewer\.compact \.v-body\{[^}]*max-height:none/);
  assert.match(css, /\.viewer\.compact \.v-body\{[^}]*min-height:0/,
    "the compact band wins over the base min-height (more specific, and later in the file)");
});

test("#62-14 焦点カードはラベルと本文抜粋も出す", () => {
  assert.ok(render.includes("for (const label of card.labels ?? []) meta.append(el('span', 'chip', label));"));
  assert.ok(render.includes("bodyEl.textContent = bodyExcerpt(card.body);"));
  assert.ok(render.includes("function bodyExcerpt(body: string | null | undefined): string {"));
  assert.ok(render.includes("row.append(head, title, meta, body, moves);"), "the focus row now has a body line");
});

test("閉じたダイアログは描かない: 土台の display:flex が dialog:not([open]) を潰さない", () => {
  assert.match(css, /\.viewer:not\(\[open\]\),\.dvd:not\(\[open\]\),\.detail:not\(\[open\]\)\{display:none\}/,
    "UA の display:none は author の display:flex に負けるので、閉じた殻を自分で消す");
  const at = css.indexOf(".viewer:not([open])");
  assert.ok(at > 0, "the rule exists");
  for (const base of [".detail{", ".viewer{", ".dvd{"]) {
    assert.ok(at > css.indexOf(base), `base rule ${base} comes first, so [open] itself is untouched`);
  }
  // メディアクエリの中に入れると、幅によって閉じた殻が戻る。ブレースの深さ 0 = 外。
  let depth = 0;
  for (const ch of css.slice(0, at)) {
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
  }
  assert.equal(depth, 0, "the rule sits at the top level, not inside a @media block");
});

test("#70 全体タブ: 全体ボタンは1行目（全板の隣）、本体は画面下まで伸びる", () => {
  assert.match(render, /top\.append\(brand, pick, searchWrap, overviewBtn, el\('div', 'grow'\)/,
    "the cross-project switch joins 全板 in row one");
  assert.match(render, /tools\.append\(newForm, focusBtn, staleWrap, sep\(\),\s*boardBtn, graphBtn, ganttBtn, delivBtn\)/,
    "the tools row keeps the rest, in the same order, without 全体");
  assert.ok(!/tools\.append\([^)]*overviewBtn/.test(render), "no second copy of 全体 in the tools row");
  assert.match(render, /toggle\(view\.overviewBtn, s\.overview\);/, "the .on toggle does not depend on the DOM position");
  assert.match(css, /\.ov\{[^}]*min-height:calc\(100vh - var\(--top-h,45px\) - 62px - var\(--band-h,0px\)\)/,
    "the overview fills down to the footer, like .board and .deliv");
  assert.match(css, /@media \(max-width:900px\)\{[\s\S]{0,700}?\.ov\{min-height:0\}/,
    "phones scroll the page instead");
});

test("#63 全モーダルは実効ビューポート(dvh): vh のフォールバック + dvh の本命", () => {
  assert.match(css, /\.detail\{[^}]*max-height:calc\(100vh - 16px\);max-height:calc\(100dvh - 16px\);overflow-y:auto/, "detail scrolls itself inside a real viewport");
  assert.ok(!css.includes("max-height:90vh"), "no dialog budgets against the address-bar viewport");
  assert.ok(!css.includes("max-height:92vh"));
  assert.ok(css.includes(".dvd{width:min(760px,94vw);max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);display:flex;flex-direction:column;overflow:hidden"), "the dvd is a column capped by dvh");
  assert.match(css, /\.dvd-body\{[^}]*flex:1;min-height:0;overflow-y:auto/, "and only its body scrolls");
  assert.match(css, /\.viewer\{[^}]*max-height:calc\(100dvh - 16px\);[^}]*overflow:hidden/, "the viewer is a column too");
  assert.match(css, /\.v-body\{[^}]*flex:1;min-height:min\(36vh,240px\);overflow:auto/,
    "media scrolls inside the body, and a media with no natural size yet (loading / 404 / no metadata) still gets a body");
  assert.match(css, /\.v-img\{[^}]*calc\(100dvh - /, "media heights are dvh-based");
  assert.ok(css.includes(".v-frame{width:min(1000px,90vw);height:calc(100vh - 112px);height:calc(100dvh - 112px)"), "an iframe gets the same budget");
  assert.match(css, /\.qres\{[^}]*max-height:min\(60dvh,460px\)/);
  assert.ok(css.includes("max-height:min(70dvh,520px)"), "the mobile dropdown too");
  assert.match(css, /@media \(max-width:900px\)\{[\s\S]{0,2000}?\.detail,\.dvd,\.viewer\{max-height:calc\(100vh - 12px\);max-height:calc\(100dvh - 12px\)\}/, "phones keep a margin on both sides");
});

test("#66 ダイアログの縦位置は CSS で中央を明示（UA の静的配置に任せない）", () => {
  for (const cls of ["detail", "dvd", "viewer"]) {
    assert.match(css, new RegExp("\." + cls + "\{[^}]*position:fixed;inset:0;margin:auto\}"), cls + " is pinned to the viewport and centred by CSS");
  }
});

test("#63 右クリックメニューは画面の外に出ない", () => {
  assert.match(css, /\.ctxmenu\{[^}]*max-height:calc\(100dvh - 16px\);overflow-y:auto/);
  assert.ok(render.includes("m.style.left = `${Math.max(pad, x + r.width > window.innerWidth - pad ? x - r.width : x)}px`;"), "already clipped on the right");
  assert.ok(render.includes("m.style.top = `${Math.max(pad, y + r.height > window.innerHeight - pad ? y - r.height : y)}px`;"), "and on the bottom");
});

test("#63 build 表示はフッターへ: ツールバーには残さない", () => {
  assert.ok(render.includes("const foot = el('div', 'foot');"), "a footer element exists");
  assert.ok(render.includes("foot.append(status);"));
  assert.ok(!render.includes("sep(), status)"), "the tools row no longer ends with the status line");
  assert.ok(render.includes("deliv, toast, foot);"), "the footer is the last child of the flow, not a fixed overlay");
  assert.match(css, /\.foot\{[^}]*justify-content:flex-end;[^}]*border-top:1px solid var\(--line\)/, "right-aligned, with a rule above it");
  assert.match(css, /\.foot \.status\{[^}]*text-overflow:ellipsis/, "one line on a phone, even if it clips");
});

test("#65 成果物タブは板と同じ高さ予算を持ち、フッターは画面の下に残る", () => {
  assert.match(css, /\.deliv\{[^}]*min-height:calc\(100vh - var\(--top-h,45px\) - 62px - var\(--band-h,0px\)\)/, "short 成果物 does not lift the footer into the middle of the screen");
  const mobile = css.slice(css.indexOf("@media (max-width:900px)"));
  assert.ok(mobile.includes(".deliv{min-height:0}"), "phones keep the stacked page scroll");
});

test("#64 モバイルのヘッダーとダイアログは指の寸法（デスクトップは不変）", () => {
  const mobile = css.slice(css.indexOf("@media (max-width:900px)"));
  const desktop = css.slice(0, css.indexOf("@media (max-width:900px)"));
  assert.ok(mobile.includes(".top input:not([type=checkbox]):not([type=radio]),.top select{font-size:16px;min-height:36px}"), "検索欄とプロジェクト選択は 16px/36px");
  assert.ok(mobile.includes(".top .tools .newproj input{font-size:16px}"), "12px 指定に勝つ");
  assert.ok(mobile.includes(".top button,.top .toggle{min-height:36px;font-size:13px}"), "30px/12px の詰めに勝つ");
  assert.ok(mobile.includes(".f-l{font-size:12px}"), "詳細の項目ラベル");
  assert.ok(mobile.includes(".dvd .dvd-lab{font-size:12px}"), "成果物側は .dvd の土台（ブロックの後ろ）に勝たせるため .dvd を前置");
  assert.ok(mobile.includes(".dvd .dvd-body{font-size:13px}"));
  assert.ok(mobile.includes(".f-hint{font-size:11px}"));
  assert.ok(mobile.includes(".dvd .dvd-x{width:36px;height:36px"), "閉じるも同じく .dvd 前置");
  assert.ok(mobile.includes(".d-h .ic,.v-h .ic{min-width:36px;min-height:36px}"), "ダイアログの閉じるは 36px");
  assert.ok(!desktop.includes(".top button,.top .toggle{min-height:36px"), "desktop keeps its dense header");
  assert.ok(!desktop.includes(".dvd .dvd-lab{font-size:12px}"), "desktop keeps 11px");
  assert.ok(!desktop.includes(".dvd .dvd-x{width:36px"), "desktop keeps 28px");
});

// #79: カード詳細ダイアログの証跡ワンクリック添付（アップロード → カードに紐づく成果物登録）。
test("#79 証跡ボタンと隠し file input、accept、change でアップロード→成果物作成", () => {
  assert.match(detail, /const evBtn = el\('button', 'ghost ev-btn', '証跡を添付'\);/);
  assert.match(detail, /const evPick = el\('input', 'd-file ev-file'\);/);
  assert.match(detail, /evPick\.type = 'file';/);
  assert.match(detail, /evPick\.accept = ATTACH_ACCEPT;/);
  assert.match(detail, /evPick\.hidden = true;/);
  assert.match(detail, /evBtn\.addEventListener\('click', \(\) => evPick\.click\(\)\);/);
  assert.match(detail, /evBtn\.disabled = true;\s*evBtn\.textContent = 'アップロード中…';/);
  assert.match(detail, /evBtn\.disabled = false; evBtn\.textContent = '証跡を添付'; evPick\.value = '';/,
    "busy is cleared and the input resets so the same file can be picked again");
  assert.match(detail, /h\.onUploadEvidence\(k, file\)/, "change delegates to the app handler");
  assert.match(detail, /onUploadEvidence\(key: CardKey, file: File\): Promise<boolean>;/, "handler is on the interface");

  assert.match(app, /async function doUploadEvidence\(key: CardKey, file: File\): Promise<boolean> \{/);
  assert.match(app, /await uploadAttachment\(cur\.projectId, \{ cardId: cur\.id \}, file\.name, file\);/,
    "POSTs the file to /api/attachments?project=<slug>&cardId=<id> via the existing helper");
  assert.match(app, /await createDeliverable\(\{ project: cur\.projectId, title: file\.name, ref: attachment\.src, cardId: cur\.id \}\);/,
    "creates the deliverable with the file name, attachment.src, and this card");
  assert.match(app, /catch \(e\) \{\s*store\.error = describe\(e\);\s*showToast\(view, describe\(e\)\);\s*return false;\s*\}/,
    "the existing error path surfaces failures");
  assert.match(app, /onUploadEvidence: \(key, file\) => doUploadEvidence\(key, file\),/);
});

// #80: card detail handover memo (separate from body, saved via the same patch path as comments).
test("#80 引き継ぎメモの textarea と blur/Enter 保存の配線", () => {
  assert.match(detail, /const handover = el\('textarea', 'f-body'\);/);
  assert.match(detail, /handover\.rows = 4;/);
  assert.match(detail, /handover\.placeholder = '次のセッションへの引き継ぎ…';/);
  assert.match(detail, /field\('引き継ぎメモ', handover\)/);
  assert.match(detail, /handover\.addEventListener\('blur', commitHandover\);/);
  assert.match(detail, /h\.onSaveHandover\(key, handover\.value\)/);
  assert.match(detail, /if \(!key \|\| handover\.value === handover\.dataset\.saved\) return;/);
  assert.match(app, /onSaveHandover: \(key, handover\) => \{[\s\S]*?doSave\(key, \{ handover \}\)/);
});

// #81: 全体タブの DOING カードに 2 日以上で「停滞 Nd」を出す（描画時に Date.now で判定）。
test("#81 全体タブの停滞バッジは movedAt 優先・2日境界・行に表示", () => {
  assert.match(store, /export function staleDays\(card: Pick<Card, 'movedAt' \| 'createdAt'>, now = Date\.now\(\)\): number \{/);
  assert.match(store, /const at = Date\.parse\(card\.movedAt \|\| card\.createdAt\);/,
    "movedAt falls back to createdAt when missing");
  assert.match(store, /age >= 2 \* 24 \* 3600 \* 1000/, "the threshold is exactly two days");
  assert.match(render, /const now = Date\.now\(\);/);
  assert.match(render, /staleDays\(c, now\)/, "the badge is computed at paint time");
  assert.match(render, /'chip warn ov-stale', `停滞 \$\{days\}d`/, "the badge says 停滞 Nd");
  assert.match(render, /b\.append\(lead\);/, "badges sit in the overview row");
  assert.match(css, /\.ov-lead\{min-width:0;display:flex;flex-direction:column;gap:4px\}/);
  assert.match(css, /\.ov-stales\{display:flex;gap:4px;flex-wrap:wrap\}/);
});

// #82: card detail read-only metadata rows (session/updated/moved/commit) with short display + full title.
test("#82 カード詳細の作業中メタ行", () => {
  assert.match(detail, /function metaRow\(label: string, value: HTMLElement\): HTMLElement \{/);
  assert.match(detail, /function dateText\(iso: string \| null \| undefined\): string \{\s*if \(!iso\) return 'なし';\s*return iso\.slice\(0, 16\)\.replace\('T', ' '\);\s*\}/);
  assert.match(detail, /metaRow\('セッション', metaSession\)/);
  assert.match(detail, /metaRow\('更新', metaUpdated\)/);
  assert.match(detail, /metaRow\('移動', metaMoved\)/);
  assert.match(detail, /metaRow\('commit', metaCommit\)/);
  assert.match(detail, /metaSession\.textContent = sid \? sid\.slice\(0, 8\) \+ '…' : 'なし';/);
  assert.match(detail, /metaSession\.title = sid \?\? '';/);
  assert.match(detail, /metaUpdated\.textContent = dateText\(card\.updatedAt\);/);
  assert.match(detail, /metaMoved\.textContent = dateText\(card\.movedAt\);/);
  assert.match(detail, /metaCommit\.textContent = commit \? commit\.slice\(0, 7\) : 'なし';/);
  assert.match(detail, /metaCommit\.title = commit \?\? '';/);
});

test("#102 板タブ: ヘッダーに「板」ボタンがあり、他の全面表示を畳んで板に戻る", () => {
  assert.match(render, /const boardBtn = el\('button', 'toggle', '▦'\);/);
  assert.match(render, /boardBtn\.addEventListener\('click', \(\) => h\.onToggleBoard\(\)\);/);
  assert.match(render, /tools\.append\(newForm, focusBtn, staleWrap, sep\(\),\s*boardBtn, graphBtn, ganttBtn, delivBtn\);/,
    "板は view switch の先頭");
  assert.match(render, /toggle\(view\.boardBtn, !s\.overview && !s\.graph && !s\.gantt && !s\.deliv && !s\.focus\);/,
    "板は「他の全面表示がどれも選ばれていない」とき点灯する");
  assert.match(app, /onToggleBoard: \(\) => \{\s*store\.overview = false;\s*store\.graph = false;\s*store\.gantt = false;\s*store\.deliv = false;\s*store\.focus = false;/,
    "押すと全部畳んで板へ");
  assert.match(app, /syncEvents\(\);\s*render\(\);/);
});

test("#103 成果物ダイアログのプレビューは flex で潰れない（.dvd-body の子は shrink しない）", () => {
  assert.match(css, /\.dvd-body > \*\{flex:0 0 auto\}/, "2px に潰れていた .dvd-prev の対策");
  assert.match(css, /\.dvd-prev\{[^}]*aspect-ratio:16\/9/, "プレビュー枠の形はそのまま");
});
