// Keyed DOM rendering: nodes are created once per key and only moved/updated afterwards.
// The v1 regression this prevents: a full innerHTML wipe on every poll, which threw away focus,
// scroll position, and let stale nodes survive with the previous board's data.
import type {
  Card, ColumnDef, Deliverable, GraphLayout, GraphNode, NotificationLevel, SearchHit,
} from '../../src/shared/dto.js';
import type { TimelineEvent } from '../../src/shared/events.js';
import { cardRefFileSrc, deliverableFileSrc, deliverableViewSrc, type LoopInfo } from './api.js';
import { deliverableItems, kindOf, meanLuma, mediaBox, posterCandidates, sharedViewer, stopMedia } from './viewer.js';
import {
  acceptanceProgress, blocksCards, cardKey, cardMatches, cardsInColumn, daysSinceMoved, isBlocked, isClosed, staleDays,
  isDoneColumn, isStalled, lastActorOf, openBlockers, readyCards, reviewCards, verdictOf, deliverableVerdictOf, delivMatches,
  isArchivedDeliverable, archiveShown, sortReviewRows, needsComment,
  verdictShown, VERDICTS, DONE_PREVIEW, type CardKey, type DelivMode, type DelivSortCol, type DelivVerdict, type Pane, type ReviewSortRow, type Store, type Verdict,
} from './store.js';
export type { Verdict } from './store.js';

import { renderGantt, type GanttScale } from './gantt.js';


/** 詳細表の列見出し。col は列ソートのキー、label は表示名。 */
export const RV_COLS: { col: Exclude<DelivSortCol, ''>; label: string }[] = [
  { col: 'title', label: '成果物' },
  { col: 'card', label: '対象' },
  { col: 'col', label: '工程' },
  { col: 'verdict', label: '判定' },
  { col: 'comment', label: 'コメント' },
  { col: 'updated', label: '更新' },
];

export interface Handlers {
  onProject(slug: string): void;
  onCreateProject(name: string): Promise<boolean>;
  onDeleteProject(slug: string): void;
  /** Resolves true when the card was created (the input is cleared only then). */
  onAddCard(columnId: string, title: string): Promise<boolean>;
  onMove(key: CardKey, columnId: string): void;
  onDelete(key: CardKey): void;
  /** Marquee or menu picked these; an empty array clears. */
  onSelect(keys: CardKey[]): void;
  /** Delete every selected card behind one confirmation. */
  onDeleteMany(keys: CardKey[]): void;
  onSetPriority(key: CardKey, priority: number): void;
  onEdit(key: CardKey): void;
  /** Open the full detail dialog (fields, dependencies, deliverables, history). */
  onOpen(key: CardKey): void;
  onToggleFocus(): void;
  /** Fold/unfold the done column (its newest DONE_PREVIEW stay visible). */
  onToggleDone(): void;
  /** How many days in DOING count as stalled; 0 turns the flag off. */
  onStaleDays(days: number): void;
  /** 成果物パネルの並びを新→旧 / 旧→新 に設定する（列ソートは解除。保存も呼び出し側）。 */
  onDelSort(sort: 'new' | 'old'): void;
  /** 詳細表の列ヘッダー押下。同じ列なら向きを反転、別の列なら昇順。 */
  onDelCol(col: DelivSortCol): void;
  /** 判定フィルタ（すべて / 判定済 / 未判定）。並びは変えず、出すものだけを絞る。 */
  onDelivVerdict(v: DelivVerdict): void;
  /** アーカイブだけ表示の切替（保存も呼び出し側）。 */
  onToggleDelivArchive(): void;
  /** 帯の列幅を離した時/キーで動かした時に保存する（幅の真実は CSS 変数）。 */
  onDelivWidth(): void;
  /** 帯の高さを離した時/キーで動かした時に保存する（高さの真実は CSS 変数）。 */
  onDelivHeight(): void;
  onDeleteDeliverable(projectId: string, id: number): void;
  /** Search box text (the caller debounces) and closing the results overlay. */
  onSearch(q: string): void;
  onCloseSearch(): void;
  /** Open a card by id on the current board (notification, loop next, graph node). */
  onOpenCard(id: number): void;
  /** Open a search hit, switching boards first when the hit lives on another one (A1). */
  onOpenHit(hit: SearchHit): void;
  /** Search every board instead of the current one. */
  onToggleSearchAll(): void;
  onToggleGantt(): void;
  onGanttScale(scale: GanttScale): void;
  onTogglePane(pane: Pane): void;
  onToggleOverview(): void;
  onToggleGraph(): void;
  /** Narrow the board to cards matching the search box (saved views with focus). */
  onToggleFocusQuery(on: boolean): void;
  /** Resolves the server's complaint (already formatted) or null when the patch was accepted. */
  onEditColumn(columnId: string, patch: { name?: string; wipLimit?: number | null }): Promise<string | null>;
  onLoop(action: 'start' | 'stop' | 'tick'): void;
  /** 成果物タブ（Review Board）。板・全体・依存マップ・時間と同じく排他の表示面。 */
  onToggleDeliv(): void;
  /** 板（TODO / DOING / DONE）へ戻す。他の全面表示とフォーカスを畳む。 */
  onToggleBoard(): void;
  /** サイドバーのタブ切替（通知 / イベント）。保存は呼び出し側。 */
  onSideTab(tab: 'notifications' | 'events'): void;
  /** サイドバー全体の開閉。閉じていたら最後に開いていたタブを開く。 */
  onToggleSide(): void;
  /** 左列のラベル絞込。保存は呼び出し側（saveUi）。 */
  onDelivFilter(text: string): void;
  /** 成果物検索（#id / タイトル / ref / 種別 / 紐付け先カード名）。保存は呼び出し側（saveUi）。 */
  onDelivQuery(text: string): void;
  /** 成果物タブの表示切替（詳細 / サムネ）。app.ts が kb-deliv-mode に書く。 */
  onDelivMode(mode: DelivMode): void;
  /** サムネの大きさ（px）。グリッドへの反映は呼び出し側でやらず render 側で済ませ、保存だけ頼む。 */
  onDelivThumbSize(n: number): void;
  /** 判定を1つだけ残す。null は3つとも外す。 */
  onVerdict(key: CardKey, label: Verdict | null): void;
  /** コメント = カードの body。値が変わった時だけ呼ばれる。 */
  onComment(key: CardKey, body: string): void;
  /** 孤立成果物をカードへ紐付ける（判定欄はカードセル側にしか無い）。版違いを束ねたセルは id が複数。 */
  onAttachDeliverable(deliverableIds: readonly number[], cardId: number): void;
  /** 孤立成果物の判定: カードのラベルではなく、成果物自身の meta.verdict に書く。 */
  onDeliverableVerdict(deliverableId: number, verdict: Verdict | null): void;
  /** 成果物のコメント: その版自身の meta.userComment に書く（#75/#112）。 */
  onDeliverableComment(deliverableId: number, comment: string): void;
  /** 成果物の明示アーカイブ（meta.archived）を切り替える。 */
  onDeliverableArchive(deliverableId: number, archived: boolean): void;
}

interface ColView {
  el: HTMLElement;
  name: HTMLElement;
  count: HTMLElement;
  list: HTMLElement;
  /** "show the rest" / "fold" button on the done column; hidden on every other column. */
  more: HTMLElement;
  editEl: HTMLElement;
  editName: HTMLInputElement;
  editWip: HTMLInputElement;
  editNote: HTMLElement;
}

export interface View {
  root: HTMLElement;
  /** The sticky header; its height offsets the fixed panes. */
  top: HTMLElement;
  h: Handlers;
  select: HTMLSelectElement;
  newName: HTMLInputElement;
  status: HTMLElement;
  /** "fetch in flight" tell in the header; the status line itself lives in the footer. */
  spin: HTMLElement;
  errBar: HTMLElement;
  empty: HTMLElement;
  board: HTMLElement;
  /** "N 件選択" bar; parked right above the board, reused across renders. */
  selbar: HTMLElement;
  focus: HTMLElement;
  focusCount: HTMLElement;
  focusList: HTMLElement;
  focusEmpty: HTMLElement;
  focusBtn: HTMLButtonElement;
  /** Days-in-DOING threshold for the 停滞 flag; persisted with the other UI prefs. */
  stale: HTMLInputElement;
  /** 成果物: a fixed strip at the bottom of the window, mounted once, drawn per project. */
  toast: HTMLElement;
  toastMsg: HTMLElement;
  toastUndo: HTMLButtonElement;
  cols: Map<string, ColView>;
  cards: Map<CardKey, HTMLElement>;
  focusRows: Map<CardKey, HTMLElement>;
  projectSig: string;
  focusSig: string;
  // ---- v2 surfaces
  q: HTMLInputElement;
  qres: HTMLElement;
  searchAllBtn: HTMLButtonElement;
  sideBtn: HTMLButtonElement;
  /** One rolled-up count: three badges in a row read as three unrelated numbers. */
  notifBadge: HTMLElement;
  overviewBtn: HTMLButtonElement;
  graphBtn: HTMLButtonElement;
  ganttBtn: HTMLButtonElement;
  boardBtn: HTMLButtonElement;
  loopBar: HTMLElement;
  loopStatus: HTMLElement;
  loopText: HTMLElement;
  loopNext: HTMLButtonElement;
  loopStart: HTMLButtonElement;
  loopStop: HTMLButtonElement;
  loopTick: HTMLButtonElement;
  overview: HTMLElement;
  overviewSig: string;
  graph: HTMLElement;
  graphSig: string;
  gantt: HTMLElement;
  /** 成果物タブ: 帯（成果物ストリップ）と Review Board を載せる全面。 */
  deliv: HTMLElement;
  delivBtn: HTMLButtonElement;
  delivFilter: HTMLInputElement;
  /** 成果物検索。組み直しても要素は 1 つのまま: 入力中のフォーカスとキャレットが残る。 */
  delivQuery: HTMLInputElement;
  delivSort: HTMLButtonElement;
  /** 詳細表の列見出し。aria-sort と ▲/▼ を描き直すために参照を残す。 */
  delivHeads: Record<string, { th: HTMLTableCellElement; arrow: HTMLElement }>;
  /** すべて / 判定済 / 未判定 の 3 ボタン。.on が今のフィルタ（並びには効かない）。 */
  delivVerdictSeg: Record<DelivVerdict, HTMLButtonElement>;
  delivArchiveBtn: HTMLButtonElement;
  /** 詳細 / サムネの 2 ボタン。.on が今の表示。 */
  delivMode: { table: HTMLButtonElement; thumb: HTMLButtonElement };
  delivThumbs: HTMLElement;
  /** サムネの大きさのスライダー（効果は --rv-tw 経由でサムネ側だけ）。 */
  delivThumb: HTMLInputElement;
  /** サムネの大きさ（詳細モードでは隠す）と、その現在値の文字表示。 */
  delivThumbWrap: HTMLElement;
  delivThumbVal: HTMLElement;
  delivCount: HTMLElement;
  delivCards: HTMLElement;
  delivTable: HTMLTableElement;
  delivBody: HTMLElement;
  delivSig: string;
  locks: HTMLElement;
  locksText: HTMLElement;
  locksSig: string;
  side: HTMLElement;
  sideNotif: HTMLElement;
  sideEvents: HTMLElement;
  sideTabNotif: HTMLButtonElement;
  sideTabEvents: HTMLButtonElement;
  evBody: HTMLElement;
  evSig: string;
  paneSig: { notif: string };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

/** #113: アイコンだけのボタンに常時見えるミニ caption を添える折衷。読み上げとホバーの詞は aria-label / title が持つ。 */
function iconBtn(cls: string, glyph: string, cap: string): HTMLButtonElement {
  const b = el('button', cls ? `${cls} icap` : 'icap');
  b.append(el('span', 'bi', glyph), el('span', 'bl', cap));
  return b;
}

/** Reorders/removes only what changed; nodes not in `items` are dropped. */
export function keyedDiff(container: HTMLElement, items: HTMLElement[]): void {
  const keep = new Set<Element>(items);
  for (const node of Array.from(container.children)) if (!keep.has(node)) node.remove();
  let ref: ChildNode | null = container.firstChild;
  for (const item of items) {
    if (item === ref) { ref = (ref as ChildNode).nextSibling; continue; }
    container.insertBefore(item, ref);
  }
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Shows `message`. With `undo` the toast stays up long enough to press it. */
export function showToast(view: View, message: string, undo?: () => void, urgent = false): void {
  // An undo on screen is a live offer; a passing notification must not take it away.
  // Failures pass urgent: they are the one thing a live undo must not swallow.
  if (!undo && !urgent && !view.toast.hidden && !view.toastUndo.hidden) return;
  view.toastMsg.textContent = message;
  view.toastUndo.hidden = !undo;
  view.toastUndo.onclick = undo ? () => { view.toast.hidden = true; undo(); } : null;
  view.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  // A delete commits at 6s (UNDO_MS in app.ts); hiding the button a shade earlier keeps a
  // button that is visible from being a button that no longer does anything.
  toastTimer = setTimeout(() => { view.toast.hidden = true; }, undo ? 5500 : 5000);
}

interface MenuItem { label: string; run: () => void; disabled?: boolean; danger?: boolean }

// One menu node on <body>, filled on open. Its close listeners live only while it is open:
// a document-level capture listener added per right-click would pile up one per click.
let menuEl: HTMLElement | null = null;
let menuUnlisten: (() => void) | null = null;

function cardMenu(): HTMLElement {
  if (!menuEl) {
    menuEl = el('div', 'ctxmenu');
    menuEl.hidden = true;
    document.body.append(menuEl);
  }
  return menuEl;
}

function closeCardMenu(): void {
  if (!menuEl || menuEl.hidden) return;
  menuEl.hidden = true;
  menuUnlisten?.();
  menuUnlisten = null;
}

/** Right-click menu for one card. Item order follows v1's ctxCardItems. */
function openCardMenu(view: View, s: Store, key: CardKey, x: number, y: number): void {
  closeCardMenu(); // a second right-click while open replaces the items and the listeners
  const card = s.cards[key];
  if (!card) return;
  const h = view.h;
  const n = card.priority;
  const picked = s.selection.has(key);
  const entries: (MenuItem | { sep: true })[] = [
    { label: '編集…', run: () => h.onEdit(key) },
    { label: '詳細を開く', run: () => h.onOpen(key) },
    ...s.columnOrder
      .filter(id => id !== card.columnId && s.columns[id])
      .map(id => ({ label: `「${s.columns[id].name}」へ移動`, run: () => h.onMove(key, id) })),
    { label: `優先度 +1（今 ${n}）`, run: () => h.onSetPriority(key, n + 1), disabled: n >= 99 },
    { label: `優先度 −1（今 ${n}）`, run: () => h.onSetPriority(key, n - 1), disabled: n <= -99 },
    { sep: true },
    picked
      ? { label: '選択から外す', run: () => h.onSelect([...s.selection].filter(k => k !== key)) }
      : { label: '選択に追加', run: () => h.onSelect([...s.selection, key]) },
    { label: '削除', run: () => h.onDelete(key), danger: true },
  ];

  const m = cardMenu();
  m.textContent = '';
  let first: HTMLButtonElement | null = null;
  for (const e of entries) {
    if ('sep' in e) { m.append(el('div', 'sep')); continue; }
    const b = el('button', e.danger ? 'danger' : undefined, e.label);
    b.type = 'button';
    b.disabled = Boolean(e.disabled);
    if (!e.disabled) {
      b.addEventListener('click', () => { closeCardMenu(); e.run(); });
      first = first ?? b;
    }
    m.append(b);
  }

  // Measure only once it is visible: a hidden node has no size to fit on screen with.
  m.hidden = false;
  const r = m.getBoundingClientRect(), pad = 4;
  m.style.left = `${Math.max(pad, x + r.width > window.innerWidth - pad ? x - r.width : x)}px`;
  m.style.top = `${Math.max(pad, y + r.height > window.innerHeight - pad ? y - r.height : y)}px`;
  first?.focus();

  const onDoc = (ev: Event): void => {
    // Esc marks itself handled: keys.ts runs its own chain and must stop at this stage.
    if (ev instanceof KeyboardEvent) { if (ev.key === 'Escape') { ev.preventDefault(); closeCardMenu(); } return; }
    // A click inside the menu is the menu's own business (the button closes it).
    if (m.contains(ev.target as Node)) return;
    closeCardMenu();
  };
  document.addEventListener('pointerdown', onDoc, true);
  document.addEventListener('keydown', onDoc, true);
  document.addEventListener('scroll', onDoc, true);
  menuUnlisten = () => {
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onDoc, true);
    document.removeEventListener('scroll', onDoc, true);
  };
}

/**
 * Marquee selection on the board's empty space. Presses that land on a card are left to DnD,
 * and presses on a control keep their click; nothing is drawn until the pointer moves 4px.
 */
function wireMarquee(board: HTMLElement, h: Handlers): void {
  let drag: { id: number; x: number; y: number; rect: HTMLElement | null; hits: CardKey[] } | null = null;

  const detach = (): void => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
  };
  const stop = (): void => {
    if (drag?.rect) drag.rect.remove();
    for (const n of board.querySelectorAll('.mq-on')) n.classList.remove('mq-on');
    document.body.classList.remove('mq-on');
    drag = null;
    detach();
  };
  const move = (ev: PointerEvent): void => {
    if (!drag || drag.id !== ev.pointerId) return;
    if (!drag.rect) {
      // Under 4px this is still a click: an empty-space click must not clear the selection.
      if (Math.abs(ev.clientX - drag.x) < 4 && Math.abs(ev.clientY - drag.y) < 4) return;
      drag.rect = el('div', 'mq');
      document.body.append(drag.rect);
      document.body.classList.add('mq-on');
    }
    const x1 = Math.min(drag.x, ev.clientX), y1 = Math.min(drag.y, ev.clientY);
    const x2 = Math.max(drag.x, ev.clientX), y2 = Math.max(drag.y, ev.clientY);
    const css = drag.rect.style;
    css.left = `${x1}px`;
    css.top = `${y1}px`;
    css.width = `${x2 - x1}px`;
    css.height = `${y2 - y1}px`;
    drag.hits = [];
    // Rect intersection, not elementFromPoint: a card the box only clips must still be taken.
    for (const node of board.querySelectorAll<HTMLElement>('.card[data-key]')) {
      const b = node.getBoundingClientRect();
      const on = b.left < x2 && b.right > x1 && b.top < y2 && b.bottom > y1;
      node.classList.toggle('mq-on', on);
      if (on) drag.hits.push(node.dataset.key as CardKey);
    }
  };
  const end = (ev: PointerEvent): void => {
    if (!drag || drag.id !== ev.pointerId) return;
    const picked = drag.rect ? drag.hits : null;
    stop(); // clear box and highlight before onSelect: it re-renders the board
    if (picked) h.onSelect(picked);
  };
  const cancel = (): void => { if (drag) stop(); }; // interrupted: leave the selection alone

  board.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || ev.pointerType === 'touch') return;
    const t = ev.target as HTMLElement;
    if (t.closest('.card, button, input, textarea, select, a, .col-h, .addrow')) return;
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, rect: null, hits: [] };
    // On window, not the board: the pointer leaving the board must not drop the pointerup.
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
  });
}

export function mount(root: HTMLElement, h: Handlers): View {
  const top = el('div', 'top');
  const brand = el('div', 'brand', 'Kanban v2');

  const pick = el('label', 'pick');
  const select = el('select');
  select.setAttribute('aria-label', 'project');
  select.addEventListener('change', () => h.onProject(select.value));
  const delProject = el('button', 'ic danger', '×');
  delProject.type = 'button';
  delProject.title = 'このプロジェクトを削除';
  delProject.addEventListener('click', () => {
    if (select.value) h.onDeleteProject(select.value);
  });
  pick.append(el('span', 'lbl', 'project'), select, delProject);

  const newForm = el('form', 'newproj');
  const newName = el('input');
  newName.placeholder = 'new project name';
  newName.setAttribute('aria-label', 'new project name');
  const newBtn = iconBtn('', '＋', '作成');
  newBtn.type = 'submit';
  newBtn.title = '新しいプロジェクトを作成';
  newBtn.setAttribute('aria-label', '作成');
  newForm.append(newName, newBtn);
  newForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const name = newName.value.trim();
    if (!name) return;
    void h.onCreateProject(name).then(ok => { if (ok) newName.value = ''; });
  });

  const focusBtn = iconBtn('toggle', '◎', 'フォーカス');
  focusBtn.type = 'button';
  focusBtn.title = 'フォーカス: いま着手できるカードだけを表示';
  focusBtn.setAttribute('aria-label', 'フォーカス');
  focusBtn.addEventListener('click', () => h.onToggleFocus());
  // ---- stale threshold: v1 hard-coded 7 days; the header makes it a setting.
  const staleWrap = el('label', 'stale-set');
  staleWrap.title = 'DOING のカードが動かないまま何日で「停滞」とするか（0 で無効）';
  const stale = el('input', 'stale-days');
  stale.type = 'number';
  stale.min = '0';
  stale.max = '365';
  stale.step = '1';
  stale.setAttribute('aria-label', '停滞とみなす日数');
  // valueAsNumber, so an empty field restores the default instead of silently meaning 0.
  stale.addEventListener('change', () => h.onStaleDays(stale.valueAsNumber));
  staleWrap.append(el('span', 'lbl', '停滞'), stale, el('span', 'unit', '日'));

  // ---- search
  const searchWrap = el('div', 'search');
  const q = el('input', 'q');
  q.type = 'search';
  q.placeholder = '検索…';
  q.setAttribute('aria-label', 'カード・成果物を検索');
  q.addEventListener('input', () => h.onSearch(q.value));
  const qres = el('div', 'qres');
  qres.hidden = true;
  qres.setAttribute('role', 'listbox');
  // #62: ↑↓ で結果を辿り、Enter で開き、Esc で閉じる。ヒント行はこの 3 つだけを書く。
  const moveHit = (delta: number): void => {
    const rows = [...qres.querySelectorAll<HTMLElement>('.q-hit')];
    if (!rows.length) return;
    const at = rows.findIndex(r => r.classList.contains('on'));
    const next = Math.max(0, Math.min(rows.length - 1, at + delta));
    rows.forEach((r, i) => r.classList.toggle('on', i === next));
    rows[next].scrollIntoView({ block: 'nearest' });
  };
  q.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); h.onCloseSearch(); q.blur(); return; }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); moveHit(ev.key === 'ArrowDown' ? 1 : -1); return; }
    if (ev.key !== 'Enter') return;
    const on = qres.querySelector<HTMLElement>('.q-hit.on');
    if (!on) return;
    ev.preventDefault();
    on.click();
  });
  // 全板: the box sends no project, the server answers for every board and each hit carries its own.
  const searchAllBtn = iconBtn('toggle searchall', '★', '全板');
  searchAllBtn.type = 'button';
  searchAllBtn.title = '全板: 全プロジェクトをまとめて検索';
  searchAllBtn.setAttribute('aria-label', '全板');
  searchAllBtn.addEventListener('click', () => h.onToggleSearchAll());
  searchWrap.append(q, searchAllBtn, qres);

  // ---- view switches (アイコン＋常時ミニ caption。読み上げは aria-label、ホバーは title)
  const boardBtn = iconBtn('toggle', '▦', '板');
  boardBtn.type = 'button';
  boardBtn.title = '板: カードのボード（TODO / DOING / DONE）';
  boardBtn.setAttribute('aria-label', '板');
  boardBtn.addEventListener('click', () => h.onToggleBoard());
  const overviewBtn = iconBtn('toggle', '⊞', '全体');
  overviewBtn.type = 'button';
  overviewBtn.title = '全体: 全プロジェクトを一画面で（総合管理）';
  overviewBtn.setAttribute('aria-label', '全体');
  overviewBtn.addEventListener('click', () => h.onToggleOverview());
  const graphBtn = iconBtn('toggle', '⌘', '依存');
  graphBtn.type = 'button';
  graphBtn.title = '依存マップ: 依存関係をレイヤで表示';
  graphBtn.setAttribute('aria-label', '依存マップ');
  graphBtn.addEventListener('click', () => h.onToggleGraph());
  const ganttBtn = iconBtn('toggle', '▤', '時間');
  ganttBtn.type = 'button';
  ganttBtn.title = '時間: due・移動・完了から時間の棒を出す（読み取り専用）';
  ganttBtn.setAttribute('aria-label', '時間');
  ganttBtn.addEventListener('click', () => h.onToggleGantt());
  const delivBtn = iconBtn('toggle', '▣', '成果物');
  delivBtn.type = 'button';
  delivBtn.title = '成果物: 成果物の帯と Review Board（成果物・判定・コメント・イベント）';
  delivBtn.setAttribute('aria-label', '成果物');
  delivBtn.addEventListener('click', () => h.onToggleDeliv());
  // ---- notifications + events: one quiet icon button, per-level counts inside it
  const notifBadge = el('span', 'nb');
  const sideBtn = el('button', 'toggle sidebtn icap');
  sideBtn.type = 'button';
  sideBtn.title = '通知とイベント';
  sideBtn.setAttribute('aria-label', '通知とイベント');
  // ベルの絵文字（🔔）はこの環境のフォントに無いので SVG で描く。
  const bell = svgEl('svg', 'sb-bell');
  bell.setAttribute('viewBox', '0 0 16 16');
  bell.setAttribute('width', '15');
  bell.setAttribute('height', '15');
  bell.setAttribute('fill', 'none');
  bell.setAttribute('stroke', 'currentColor');
  bell.setAttribute('stroke-width', '1.3');
  bell.setAttribute('stroke-linecap', 'round');
  bell.setAttribute('stroke-linejoin', 'round');
  bell.setAttribute('aria-hidden', 'true');
  const bellBody = svgEl('path');
  bellBody.setAttribute('d', 'M3 11.5h10l-1.3-1.8V6.5a4.7 4.7 0 0 0-9.4 0v3.2z');
  const bellClap = svgEl('path');
  bellClap.setAttribute('d', 'M6.4 13.2a1.8 1.8 0 0 0 3.2 0');
  bell.append(bellBody, bellClap);
  const bellWrap = el('span', 'bi');
  bellWrap.append(bell, notifBadge);
  sideBtn.append(bellWrap, el('span', 'bl', '通知'));
  sideBtn.addEventListener('click', () => h.onToggleSide());

  const status = el('div', 'status');
  // The status line moved into the tools drawer, so a slow fetch needs its own tell up here.
  const spin = el('span', 'spin', '…');
  spin.hidden = true;
  // Theme and density live on <html> as attributes, not in the store: they are presentation only,
  // so a change must not go through a render pass. The keys are v1's on purpose — the two
  // dashboards share an origin, and someone who picks light in one means it in the other.
  const themeBtn = iconBtn('toggle theme', '◐', 'テーマ');
  const densityBtn = iconBtn('toggle density', '≡', '密度');
  themeBtn.type = 'button';
  themeBtn.setAttribute('aria-label', 'テーマ切替');
  densityBtn.type = 'button';
  densityBtn.setAttribute('aria-label', '密度切替');
  const applyTheme = (light: boolean): void => {
    document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
    // アイコンだけになったので、いまどちらかは title で言う。
    themeBtn.title = light ? 'テーマ: 明 → 暗（クリックで切替・記憶する）' : 'テーマ: 暗 → 明（クリックで切替・記憶する）';
  };
  const applyDensity = (compact: boolean): void => {
    document.documentElement.setAttribute('data-density', compact ? 'compact' : 'normal');
    densityBtn.title = compact ? '密度: コンパクト → 標準（クリックで切替・記憶する）' : '密度: 標準 → コンパクト（クリックで切替・記憶する）';
  };
  themeBtn.addEventListener('click', () => {
    const light = document.documentElement.getAttribute('data-theme') !== 'light';
    applyTheme(light);
    try { localStorage.setItem('kb-theme', light ? 'light' : 'dark'); } catch { /* private mode: the choice lasts the session */ }
  });
  densityBtn.addEventListener('click', () => {
    const compact = document.documentElement.getAttribute('data-density') !== 'compact';
    applyDensity(compact);
    try { localStorage.setItem('kb-density', compact ? 'compact' : 'normal'); } catch { /* private mode: the choice lasts the session */ }
  });
  try {
    applyTheme(localStorage.getItem('kb-theme') === 'light');
    applyDensity(localStorage.getItem('kb-density') === 'compact');
  } catch { applyTheme(false); applyDensity(false); }

  // Every control is on screen, in one second row. The old disclosure only added a click to the
  // things a working session touches, and a hidden row still measured as header height.
  const sep = (): HTMLElement => el('span', 'sep');
  const tools = el('div', 'tools');
  tools.append(newForm, focusBtn, staleWrap, sep(),
    boardBtn, graphBtn, ganttBtn, delivBtn);
  // build/version は板の下に流す（ツールバーの右端だと狭い画面でラベルを食う）。
  const foot = el('div', 'foot');
  foot.append(status);

  // Theme and density are presentation, not project scope: they sit in the first row.
  // 全体 は全プロジェクト横断の表示なので、同じ横断の 全板 の隣（1 行目）に置く。
  top.append(brand, pick, searchWrap, overviewBtn, el('div', 'grow'), spin, sideBtn, themeBtn, densityBtn, tools);

  const errBar = el('div', 'err');
  errBar.hidden = true;

  // ---- loop status strip
  const loopBar = el('section', 'loop');
  loopBar.hidden = true;
  const loopStatus = el('span', 'loop-st');
  const loopText = el('span', 'loop-txt');
  const loopNext = el('button', 'link next');
  loopNext.type = 'button';
  loopNext.hidden = true;
  const loopStart = el('button', undefined, '開始');
  loopStart.type = 'button';
  const loopStop = el('button', undefined, '停止');
  loopStop.type = 'button';
  const loopTick = el('button', 'primary', '次を引く');
  loopTick.type = 'button';
  loopStart.addEventListener('click', () => h.onLoop('start'));
  loopStop.addEventListener('click', () => h.onLoop('stop'));
  loopTick.addEventListener('click', () => h.onLoop('tick'));
  loopNext.addEventListener('click', () => {
    const id = Number(loopNext.dataset.id ?? '');
    if (Number.isFinite(id) && id > 0) h.onOpenCard(id);
  });
  loopBar.append(loopStatus, loopText, loopNext, el('div', 'grow'), loopStart, loopStop, loopTick);

  // The drawers are parked below the header by --top-h. The header wraps, so its height is
  // observed instead of measured once per render pass. --loop-h keeps the 成果物 toolbar
  // stacked below the loop strip while the page scrolls.
  const parkPanels = (): void => {
    root.style.setProperty('--top-h', `${top.offsetHeight}px`);
    root.style.setProperty('--loop-h', `${loopBar.hidden ? 0 : loopBar.offsetHeight}px`);
  };
  parkPanels();
  const chromeObserver = new ResizeObserver(parkPanels);
  chromeObserver.observe(top);
  chromeObserver.observe(loopBar);

  // ---- A6: who holds this board. Display only: the UI never takes or releases a lock.
  const locksBar = el('section', 'locks');
  locksBar.hidden = true;
  locksBar.setAttribute('role', 'status');
  const locksText = el('span', 'loop-txt');
  locksBar.append(el('span', 'lock-ic', '🔒'), locksText);

  const empty = el('div', 'empty');
  empty.hidden = true;
  empty.setAttribute('role', 'status');
  const board = el('div', 'board');
  wireMarquee(board, h);
  const selbar = el('div', 'selbar');
  selbar.hidden = true;
  selbar.setAttribute('role', 'status');

  const focus = el('section', 'focus');
  focus.hidden = true;
  const focusHead = el('div', 'focus-h');
  const focusTitle = el('h2', undefined, 'いまやる');
  const focusCount = el('span', 'focus-n');
  focusHead.append(focusTitle, focusCount);
  const focusList = el('div', 'focus-list');
  const focusEmpty = el('div', 'focus-empty', '着手できるカードはない（全部ブロック中か完了）');
  focusEmpty.hidden = true;
  focus.append(focusHead, focusList, focusEmpty);


  // ---- 成果物タブ: Review Board 全面。ツールバー（追加・並び・表示切替）＋詳細表 / サムネ。
  const deliv = el('section', 'deliv');
  deliv.hidden = true;
  const review = el('div', 'rv');

  const rvSide = el('section', 'rv-side');
  const rvSideHead = el('div', 'rv-h');
  const delivCount = el('span', 'rv-n');
  rvSideHead.append(el('h2', undefined, 'カード'), delivCount);
  const delivFilter = el('input', 'rv-filter');
  delivFilter.type = 'search';
  delivFilter.placeholder = 'ラベルで絞る（例: review）';
  delivFilter.setAttribute('aria-label', 'ラベルで絞る');
  delivFilter.addEventListener('input', () => h.onDelivFilter(delivFilter.value));
  const delivCards = el('div', 'rv-cards');
  rvSide.append(rvSideHead, delivFilter, delivCards);

  // ツールバーは 1 度だけ組む: 描き直しで検索欄の打ちかけを消さない（帯の見出しと同じ理由）。
  const rvBar = el('div', 'rv-bar');
  // 検索は絞るだけ: 判定フィルタとも並びとも直交し、同じ語が表・サムネ・左一覧・孤立に効く。
  const delivQuery = el('input', 'rv-q');
  delivQuery.type = 'search';
  delivQuery.placeholder = '成果物・カードを検索…';
  delivQuery.setAttribute('aria-label', '成果物・カードを検索');
  delivQuery.addEventListener('input', () => h.onDelivQuery(delivQuery.value));
  const delivSort = el('button', 'rv-seg del-sort');
  delivSort.type = 'button';
  delivSort.addEventListener('click', () => h.onDelSort(rvSort === 'old' ? 'new' : 'old'));
  const modeTable = el('button', 'rv-seg', '詳細');
  modeTable.type = 'button';
  modeTable.title = '表で表示';
  modeTable.addEventListener('click', () => h.onDelivMode('table'));
  const modeThumb = el('button', 'rv-seg', 'サムネ');
  modeThumb.type = 'button';
  modeThumb.title = 'サムネイルで表示';
  modeThumb.addEventListener('click', () => h.onDelivMode('thumb'));
  const modeGroup = el('div', 'rv-mode');
  modeGroup.append(modeTable, modeThumb);
  // 判定フィルタ: 並びは変えず、出すカードを絞るだけ（絞込語と重ねられる）。
  const rvVerdictSeg: Record<DelivVerdict, HTMLButtonElement> = {
    all: el('button', 'rv-seg', 'すべて'),
    judged: el('button', 'rv-seg', '判定済'),
    unjudged: el('button', 'rv-seg', '未判定'),
  };
  for (const [v, b] of Object.entries(rvVerdictSeg) as [DelivVerdict, HTMLButtonElement][]) {
    b.type = 'button';
    b.title = v === 'all' ? '判定の有無で絞らない' : (b.textContent ?? '') + 'のカードだけ';
    b.addEventListener('click', () => h.onDelivVerdict(v));
  }
  const rvVerdict = el('div', 'rv-mode');
  rvVerdict.append(...Object.values(rvVerdictSeg));
  // アーカイブだけ表示: 判定からの派生状態。判定フィルタ・検索とは直交し、両方の条件を AND で使う。
  const delivArchive = el('button', 'rv-seg del-archive', 'アーカイブだけ');
  delivArchive.type = 'button';
  delivArchive.title = 'アーカイブ済みだけを表示（オフは一覧から除外）';
  delivArchive.addEventListener('click', () => h.onToggleDelivArchive());

  // サムネの大きさ: 真実はコンテナの CSS 変数 --rv-tw。input は変数を書いて保存を頼むだけで、
  // 描き直しはしない（組み直すと書きかけのコメントとスライダーのドラッグが飛ぶ）。
  const delivThumb = el('input', 'rv-tw');
  delivThumb.type = 'range';
  delivThumb.min = '120';
  delivThumb.max = '1200';
  delivThumb.step = '10';
  delivThumb.value = '180';
  delivThumb.setAttribute('aria-label', 'サムネイルの大きさ');
  delivThumb.title = 'サムネイルの大きさ（120〜1200px）';
  // #61: つまみだけでは何 px か分からないので、現在値を文字でも出す。
  const delivThumbVal = el('span', 'rv-tw-v', delivThumb.valueAsNumber + 'px');
  const delivThumbWrap = el('div', 'rv-tw-wrap');
  delivThumbWrap.append(delivThumb, delivThumbVal);
  delivThumb.addEventListener('input', () => {
    delivThumbs.style.setProperty('--rv-tw', delivThumb.valueAsNumber + 'px');
    delivThumbVal.textContent = delivThumb.valueAsNumber + 'px';
    h.onDelivThumbSize(delivThumb.valueAsNumber);
  });
  rvBar.append(delivQuery, el('div', 'grow'), delivSort, rvVerdict, delivArchive, modeGroup, delivThumbWrap);

  // 中央: 詳細は 1 行 = 1 カード。見出しは sticky なので、長い列でも何の列か見失わない。
  const delivTable = el('table', 'rv-table');
  const rvThead = el('thead');
  const rvHrow = el('tr');
  const delivHeads = {} as View['delivHeads'];
  for (const { col, label } of RV_COLS) {
    const th = el('th');
    th.setAttribute('aria-sort', 'none');
    const btn = el('button', 'rv-thbtn');
    btn.type = 'button';
    const arrow = el('span', 'rv-arrow');
    btn.append(label, arrow);
    btn.addEventListener('click', () => h.onDelCol(col));
    th.append(btn);
    rvHrow.append(th);
    delivHeads[col] = { th, arrow };
  }
  rvThead.append(rvHrow);
  const delivBody = el('tbody');
  delivTable.append(rvThead, delivBody);
  const delivThumbs = el('div', 'rv-thumbs');
  delivThumbs.hidden = true;
  // 初期値はここで当てる: 以降 --rv-tw が未設定の瞬間を作らない（app.ts が保存値で上書きする）。
  delivThumbs.style.setProperty('--rv-tw', delivThumb.valueAsNumber + 'px');
  const rvMain = el('section', 'rv-main');
  rvMain.append(rvBar, delivTable, delivThumbs);

  review.append(rvMain, rvSide);
  deliv.append(review);

  // Outside click / Escape close the search overlay (the box keeps its text).
  document.addEventListener('pointerdown', (ev) => {
    const target = ev.target as Node | null;
    if (qres.hidden || !target || searchWrap.contains(target)) return;
    h.onCloseSearch();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !qres.hidden) { ev.preventDefault(); h.onCloseSearch(); }
  });

  const toast = el('div', 'toast');
  const toastMsg = el('span', 'toast-msg');
  const toastUndo = el('button', 'toast-undo', '取り消す');
  toastUndo.hidden = true;
  toast.append(toastMsg, toastUndo);
  toast.hidden = true;

  // ---- overview (総合管理) and graph replace the board while on
  const overview = el('section', 'ov');
  overview.hidden = true;
  const graph = el('section', 'graph');
  graph.hidden = true;
  const gantt = el('section', 'gantt');
  gantt.hidden = true;

  // ---- right-hand sidebar: notifications and events share one drawer, switched by tabs
  const side = el('aside', 'panel pane side');
  side.hidden = true;
  const sideHead = el('div', 'panel-h');
  const sideTabs = el('div', 'side-tabs');
  const sideTabNotif = el('button', 'side-tab on', '通知');
  sideTabNotif.type = 'button';
  sideTabNotif.addEventListener('click', () => h.onSideTab('notifications'));
  const sideTabEvents = el('button', 'side-tab', 'イベント');
  sideTabEvents.type = 'button';
  sideTabEvents.addEventListener('click', () => h.onSideTab('events'));
  sideTabs.append(sideTabNotif, sideTabEvents);
  const sideClose = el('button', 'ic', '×');
  sideClose.type = 'button';
  sideClose.title = '閉じる';
  sideClose.addEventListener('click', () => h.onToggleSide());
  sideHead.append(sideTabs, sideClose);
  const sideNotif = el('div', 'panel-body');
  const sideEvents = el('div', 'panel-body');
  const evBody = el('div', 'rv-ev');
  sideEvents.append(evBody);
  side.append(sideHead, sideNotif, sideEvents);

  root.append(top, errBar, loopBar, locksBar, empty, board, overview, graph, gantt, focus,
    side, deliv, toast, foot);
  return {
    root, top, h, select, newName, status, spin, errBar, empty, board, selbar,
    focus, focusCount, focusList, focusEmpty, focusBtn, stale, toast, toastMsg, toastUndo,
    deliv, delivBtn, delivFilter, delivQuery, delivSort, delivVerdictSeg: rvVerdictSeg, delivArchiveBtn: delivArchive, delivMode: { table: modeTable, thumb: modeThumb }, delivThumbs, delivThumb, delivThumbWrap, delivThumbVal, delivCount, delivCards, delivTable, delivBody, delivHeads, delivSig: '',
    q, qres, searchAllBtn, sideBtn, notifBadge, overviewBtn, graphBtn, ganttBtn, boardBtn,
    loopBar, loopStatus, loopText, loopNext, loopStart, loopStop, loopTick,
    overview, overviewSig: '', graph, graphSig: '', gantt, locks: locksBar, locksText, locksSig: '',
    side, sideNotif, sideEvents, sideTabNotif, sideTabEvents, evBody, evSig: '',
    paneSig: { notif: '' },
    cols: new Map(), cards: new Map(), focusRows: new Map(), projectSig: '', focusSig: '',
  };
}

function makeColumn(id: string, h: Handlers): ColView {
  const section = el('section', 'col');
  section.dataset.col = id;
  const head = el('div', 'col-h');
  const name = el('h2', 'col-name');
  const count = el('span', 'col-count');
  const editBtn = el('button', 'ic', '⚙');
  editBtn.type = 'button';
  editBtn.title = '列名と WIP 上限を編集';
  head.append(name, count, editBtn);

  // Inline column editor: empty WIP input means "no limit" (null on the wire).
  const editEl = el('form', 'col-edit');
  editEl.hidden = true;
  const editName = el('input', 'ce-name');
  editName.placeholder = '列名';
  editName.setAttribute('aria-label', 'column name');
  const editWip = el('input', 'ce-wip');
  editWip.type = 'number';
  editWip.min = '0';
  editWip.step = '1';
  editWip.placeholder = 'WIP上限（空=無制限）';
  editWip.setAttribute('aria-label', 'wip limit');
  const editSave = el('button', 'primary', '保存');
  editSave.type = 'submit';
  const editCancel = el('button', 'ghost', '×');
  editCancel.type = 'button';
  const editNote = el('div', 'ce-err');
  editNote.hidden = true;
  editEl.append(editName, editWip, editSave, editCancel, editNote);

  editBtn.addEventListener('click', () => {
    editEl.hidden = !editEl.hidden;
    editNote.hidden = true;
    if (editEl.hidden) return;
    // Seed from the rendered column so a rename does not silently reset the WIP limit.
    editName.value = name.textContent ?? '';
    editWip.value = section.dataset.wip ?? '';
    editName.focus();
  });
  editCancel.addEventListener('click', () => { editEl.hidden = true; editNote.hidden = true; });
  editEl.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const patch: { name?: string; wipLimit?: number | null } = { wipLimit: null };
    const nm = editName.value.trim();
    if (nm) patch.name = nm;
    const wip = editWip.value.trim();
    if (wip !== '') {
      const n = Number(wip);
      if (!Number.isFinite(n) || n < 0) {
        editNote.textContent = 'WIP 上限は 0 以上の数値で入力する（空=無制限）';
        editNote.hidden = false;
        return;
      }
      patch.wipLimit = Math.trunc(n);
    }
    void h.onEditColumn(id, patch).then(err => {
      if (err) { editNote.textContent = err; editNote.hidden = false; return; }
      editNote.hidden = true;
      editEl.hidden = true;
    });
  });

  const list = el('div', 'cards');
  const more = el('button', 'col-more');
  more.type = 'button';
  more.hidden = true;
  more.addEventListener('click', () => h.onToggleDone());
  const add = el('form', 'addrow');
  const input = el('input');
  input.placeholder = '#proj !2 due:2026-12-01 タスク';
  input.setAttribute('aria-label', 'add card');
  const btn = el('button', undefined, '追加');
  btn.type = 'submit';
  add.append(input, btn);
  add.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = input.value.trim();
    if (!title) return;
    void h.onAddCard(id, title).then(ok => { if (ok) input.value = ''; });
  });

  // Drop target only: the move itself stays onMove → moveCard. A same-column drop is a no-op
  // inside the repository, so it costs one round trip and changes nothing.
  const clearDrop = () => section.classList.remove('drop');
  section.addEventListener('dragover', (ev) => {
    ev.preventDefault(); // without this the browser refuses the drop
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    section.classList.add('drop');
  });
  // Entering a child fires dragleave on the section too; keep the highlight while still inside.
  section.addEventListener('dragleave', (ev) => {
    if (!section.contains(ev.relatedTarget as Node | null)) clearDrop();
  });
  section.addEventListener('drop', (ev) => {
    ev.preventDefault();
    clearDrop();
    const key = ev.dataTransfer?.getData('text/plain');
    if (key) h.onMove(key, id);
  });

  section.append(head, editEl, list, more, add);
  return { el: section, name, count, list, more, editEl, editName, editWip, editNote };
}

/** The buttons that move a card out of its column (shared by board cards and focus rows). */
function fillMoves(moves: HTMLElement, card: Card, s: Store, key: CardKey, h: Handlers): void {
  moves.textContent = '';
  for (const id of s.columnOrder) {
    const col: ColumnDef | undefined = s.columns[id];
    if (!col || id === card.columnId) continue;
    const b = el('button', 'mv', `→ ${col.name}`);
    b.type = 'button';
    b.dataset.col = id;
    moves.append(b);
  }
  moves.hidden = moves.childElementCount === 0;
  moves.onclick = (ev) => {
    const b = (ev.target as HTMLElement).closest('button[data-col]');
    if (b) h.onMove(key, (b as HTMLElement).dataset.col as string);
  };
}

function makeCardNode(key: CardKey, h: Handlers): HTMLElement {
  const node = el('div', 'card');
  node.dataset.key = key;
  // HTML5 DnD: the whole card is the handle, the key rides in text/plain for the column's drop.
  node.draggable = true;
  node.addEventListener('dragstart', (ev) => {
    node.classList.add('dragging');
    ev.dataTransfer?.setData('text/plain', key);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  });
  node.addEventListener('dragend', () => node.classList.remove('dragging'));
  const head = el('div', 'card-h');
  const prio = el('span', 'prio');
  const cid = el('span', 'cid');
  const due = el('span', 'due');
  const open = el('button', 'ic', '⤢');
  open.type = 'button';
  open.title = '詳細・依存・履歴';
  const edit = el('button', 'ic', '✎');
  edit.type = 'button';
  edit.title = 'タイトルを編集';
  const del = el('button', 'ic', '×');
  del.type = 'button';
  del.title = '削除';
  open.addEventListener('click', () => h.onOpen(node.dataset.key as CardKey));
  edit.addEventListener('click', () => h.onEdit(node.dataset.key as CardKey));
  del.addEventListener('click', () => h.onDelete(node.dataset.key as CardKey));
  head.append(prio, cid, due, open, edit, del);

  const title = el('div', 'title');
  const meta = el('div', 'meta');
  const body = el('div', 'body');
  const deps = el('div', 'deps');
  const moves = el('div', 'moves');

  node.addEventListener('dblclick', (ev) => {
    if ((ev.target as HTMLElement).closest('button, input, select, textarea')) return;
    h.onOpen(node.dataset.key as CardKey);
  });

  node.append(head, title, meta, body, deps, moves);
  return node;
}

function emptyText(s: Store): string {
  // With no project selected the only useful distinction is "the list itself failed" vs "there is none".
  if (!s.projectId) {
    return s.error
      ? 'サーバからプロジェクト一覧を取得できません。上部のエラーを確認してください。'
      : 'プロジェクトがありません。右上の欄で作成してください。';
  }
  if (s.error) return 'ボードを表示できません。';
  return 'ボードを読み込み中…';
}

/** Everything on a card that is not the title/body: priority, owner, due, blocked, acceptance, actor. */
function cardSig(card: Card): string {
  return [card.title, card.body ?? '', card.priority, card.version, card.columnId,
    card.blockedReason ?? '', card.owner ?? '', card.due ?? '', card.closedAt ?? '',
    lastActorOf(card) ?? ''].join('\u0001');
}

function depsSig(s: Store, card: Card): string {
  return [
    ...openBlockers(s, card.id).map(c => `b${c.id}`),
    ...blocksCards(s, card.id).map(c => `o${c.id}`),
  ].join(',');
}

function updateCard(node: HTMLElement, card: Card, s: Store, h: Handlers): void {
  const blockers = openBlockers(s, card.id);
  const blocked = isBlocked(s, card);
  const progress = acceptanceProgress(card.body);

  if (node.dataset.sig !== cardSig(card)) {
    node.dataset.sig = cardSig(card);
    const q = (c: string) => node.querySelector(c) as HTMLElement;
    q('.title').textContent = card.title;
    const body = q('.body');
    body.textContent = card.body ?? '';
    body.hidden = !card.body;
    const prio = q('.prio');
    prio.textContent = `p${card.priority}`;
    prio.hidden = card.priority === 0; // p0 は情報量が 0 なので出さない（#62）
    prio.classList.toggle('hot', card.priority > 0);

    const cid = q('.cid');
    cid.textContent = `#${card.id}`;

    const due = q('.due');
    const today = new Date().toISOString().slice(0, 10);
    due.textContent = card.due ? card.due : '';
    due.hidden = !card.due;
    due.classList.toggle('overdue', Boolean(card.due && card.due < today && !isClosed(card)));

    const meta = q('.meta');
    meta.textContent = '';
    if (card.owner) meta.append(el('span', 'chip owner', `@${card.owner}`));
    // A2: who last touched it. Null/undefined means "nobody we can name", so nothing is drawn.
    const actor = lastActorOf(card);
    if (actor) {
      const chip = el('span', 'chip actor', `↻ ${actor}`);
      chip.title = `最終更新者: ${actor}`;
      meta.append(chip);
    }
    if (progress.total > 0) {
      const chip = el('span', 'chip acc', `☑ ${progress.done}/${progress.total}`);
      chip.classList.toggle('acc-done', progress.done === progress.total);
      meta.append(chip);
    }
    if (card.blockedReason) meta.append(el('span', 'chip blocked-chip', `⛔ ${card.blockedReason}`));

    node.classList.toggle('blocked', blocked);
    node.classList.toggle('closed', isClosed(card) || isDoneColumn(s, card.columnId));
    const hints = [
      card.blockedReason ? `blocked: ${card.blockedReason}` : null,
      blockers.length ? `blocked by: ${blockers.map(c => `#${c.id} ${c.title}`).join(' / ')}` : null,
      ...(progress.total ? [`acceptance: ${progress.done}/${progress.total}`] : []),
    ].filter(Boolean);
    if (hints.length) node.title = hints.join('\n');
    else node.removeAttribute('title');
  }

  if (node.dataset.depsig !== depsSig(s, card)) {
    node.dataset.depsig = depsSig(s, card);
    const deps = node.querySelector('.deps') as HTMLElement;
    deps.textContent = '';
    for (const b of blockers) {
      const chip = el('span', 'chip dep', `⛔ #${b.id}`);
      chip.title = b.title;
      deps.append(chip);
    }
    for (const o of blocksCards(s, card.id)) {
      const chip = el('span', 'chip dep-out', `→ #${o.id}`);
      chip.title = o.title;
      deps.append(chip);
    }
    deps.hidden = deps.childElementCount === 0;
  }

  // Move targets depend on the column set, not on the card: rebuild only when that changes.
  const colsig = `${s.projectId}|${s.columnOrder.join(',')}|${card.columnId}`;
  if (node.dataset.colsig !== colsig) {
    node.dataset.colsig = colsig;
    fillMoves(node.querySelector('.moves') as HTMLElement, card, s, node.dataset.key as CardKey, h);
  }

  // v1's 停滞 flag. Neither the threshold nor elapsed time lives in cardSig, and movedAt only
  // changes on a move, so this rides outside the sig to follow both.
  const stalled = isStalled(s, card, s.staleDays);
  node.classList.toggle('stale', stalled);
  const metaEl = node.querySelector('.meta') as HTMLElement | null;
  let staleChip = metaEl?.querySelector('.chip.stale-chip') as HTMLElement | null | undefined;
  if (stalled) {
    if (!staleChip && metaEl) staleChip = metaEl.appendChild(el('span', 'chip warn stale-chip'));
    if (staleChip) staleChip.textContent = `${daysSinceMoved(card)}日停滞`;
  } else if (staleChip) staleChip.remove();
  if (metaEl) metaEl.hidden = metaEl.childElementCount === 0;

  node.classList.toggle('pending', s.pending.has(node.dataset.key as CardKey));
}

/** 本文の 1 行目だけを焦点カードに出す（ボードの .body と同じ下限の情報）。 */
function bodyExcerpt(body: string | null | undefined): string {
  const line = (body ?? '').trim().split('\n', 1)[0] ?? '';
  return line.length > 120 ? line.slice(0, 120) + '…' : line;
}

function focusRow(key: CardKey, h: Handlers): HTMLElement {
  const row = el('div', 'focus-row');
  row.dataset.key = key;
  const head = el('div', 'fr-h');
  const prio = el('span', 'prio');
  const cid = el('span', 'cid');
  const open = el('button', 'ic', '⤢');
  open.type = 'button';
  open.title = '詳細';
  open.addEventListener('click', () => h.onOpen(row.dataset.key as CardKey));
  head.append(prio, cid, el('div', 'grow'), open);
  const title = el('div', 'title');
  const meta = el('div', 'meta');
  const body = el('div', 'body');
  const moves = el('div', 'moves');
  row.append(head, title, meta, body, moves);
  return row;
}

// ---------------------------------------------------------------- 成果物タブ (Review Board)

/** 左の一覧で選んだ行。view ではなくモジュール変数: どの描画でも同じ 1 行だけが光る。 */
let rvPicked: CardKey | null = null;
/** key -> 中央の行。左のクリックで中央を探すのに、セレクタの文字列化は使わない。 */
let rvRows = new Map<CardKey, HTMLElement>();
/** rv-bar の 新→旧/旧→新 を押した時の反転元。マウント時に store が無いので最後の描画値を覚える。 */
let rvSort: 'new' | 'old' = 'new';

/** 検索語がカード 1 枚に当たるか: カード自身（番号・タイトル・本文・担当・ラベル）、または表に並ぶ成果物のどれか。 */
function delivShowsCard(s: Store, card: Card, q: string): boolean {
  // アーカイブは代表（最新版）のフラグで見る: 孤立グループと同じ規則（#85）。
  const linked = previewFor(card, s.deliverables);
  const newest = linked.reduce<Deliverable | null>((a, d) => (!a || d.id > a.id ? d : a), null);
  if (!archiveShown(newest ? isArchivedDeliverable(newest) : false, s.delivArchiveOnly)) return false;
  if (!q) return true;
  if (cardMatches(card, q)) return true;
  if (s.attachments.some(a => (a.cardId === card.id || linked.some(d => a.deliverableId === d.id)) && a.name.toLowerCase().includes(q))) return true;
  return linked.some(d => delivMatches(d, card.title, q));
}

/** 紐付け先カードのタイトル（検索の当たり判定用）。紐付けが無い・カードが消えたら null。 */
function cardTitleOf(s: Store, d: Deliverable): string | null {
  return d.cardId ? s.cards[cardKey(d.projectId, d.cardId)]?.title ?? null : null;
}

/** 0 件の理由を言い分ける: 判定フィルタで落ちたのか、絞込で落ちたのか、そもそも無いのか。 */
function noReviewCards(s: Store, filter: string): string {
  // 検索は絞る軸が違う: 「review: ラベルが無い」と言うと、絞込のせいだと嘘になる。
  if (s.delivQuery.trim()) return '検索語に合う成果物が無い'
    + (s.delivVerdict === 'all' ? '' : '（判定フィルタ: ' + (s.delivVerdict === 'judged' ? '判定済' : '未判定') + '）');
  if (s.delivArchiveOnly) return 'アーカイブ済みの成果物が無い'
    + (s.delivVerdict === 'all' ? '' : '（判定フィルタ: ' + (s.delivVerdict === 'judged' ? '判定済' : '未判定') + '）');
  if (s.delivVerdict !== 'all') return '判定フィルタ（' + (s.delivVerdict === 'judged' ? '判定済' : '未判定') + '）に合うカードが無い';
  return filter ? '一致するカードが無い' : '成果物か review: ラベルのカードが無い。成果物を紐付けるか review:<名前> を付けると並ぶ';
}

/** 'stage:qa' -> 'qa'。レビューが持たないラベルは板の仕事なので触らない。 */
function labelValue(card: Card, prefix: string): string | null {
  const hit = (card.labels ?? []).find(l => l.startsWith(prefix));
  const value = hit ? hit.slice(prefix.length) : '';
  return value || null;
}

function renderReview(view: View, s: Store): void {
  const filter = s.delivFilter.trim().toLowerCase();
  const q = s.delivQuery.trim().toLowerCase();
  // 空欄は review: ラベルのカードだけ。ラベル無しの全件を並べても、レビューする列は見えない。
  // 絞込と並びは store の純関数: 判定は絞るだけで、順序の式には入らない。
  const cards = reviewCards(s).filter(c => delivShowsCard(s, c, q));
  const key = cheapKeyOf(s, cards);
  // 安いキーが同じ = 骨格は変わっていない。作り直さず、判定とコメントだけを合わせる（#76）。
  // 打っている最中の欄は paintComment が触らないので、ここで止めてよい。
  if (view.delivSig === key) { syncReview(view, s, cards); return; }
  // 打っている最中に組み直すと入力が消える。下げるのは書きかけのコメント欄があるときだけ
  // —— セグメントのフォーカスは描き直しの理由にならない（判定のハイライトがあとに延びる）。
  // コメント欄は詳細表にもサムネにも出るので、判定は「タブの中」で見る。
  const ae = document.activeElement;
  if (ae instanceof HTMLInputElement && ae.classList.contains('rv-body') && view.deliv.contains(ae) && ae.value !== (ae.dataset.saved ?? '')) return;
  view.delivSig = key;
  if (document.activeElement !== view.delivFilter) view.delivFilter.value = s.delivFilter;
  // 打っている最中は触らない: 書き戻すと 1 文字ごとにキャレットが飛ぶ。
  if (document.activeElement !== view.delivQuery) view.delivQuery.value = s.delivQuery;
  // 並びと表示の見出しも作り直さず、言葉だけ差し替える。
  rvSort = s.delSort;
  view.delivSort.textContent = s.delSort === 'old' ? '旧→新' : '新→旧';
  view.delivSort.title = s.delSort === 'old' ? '古い順（クリックで新しい順）' : '新しい順（クリックで古い順）';
  view.delivSort.setAttribute('aria-pressed', String(s.delSort === 'old'));
  for (const { col } of RV_COLS) {
    const head = view.delivHeads[col];
    const on = s.delCol === col;
    const dir = s.delColDir === 'desc' ? 'descending' : 'ascending';
    head.th.setAttribute('aria-sort', on ? dir : 'none');
    head.arrow.textContent = on ? (s.delColDir === 'desc' ? '▼' : '▲') : '';
  }
  const thumbs = s.delivMode === 'thumb';
  const markMode = (b: HTMLButtonElement, on: boolean): void => {
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  };
  markMode(view.delivMode.table, !thumbs);
  markMode(view.delivMode.thumb, thumbs);
  for (const v of ['all', 'judged', 'unjudged'] as const) markMode(view.delivVerdictSeg[v], s.delivVerdict === v);
  markMode(view.delivArchiveBtn, s.delivArchiveOnly);
  view.delivTable.hidden = thumbs;
  view.delivThumbs.hidden = !thumbs;
  // サムネの大きさはサムネ表示でしか意味を持たない（#61）。詳細モードでは帯ごと隠す。
  view.delivThumbWrap.hidden = !thumbs;
  view.delivThumbVal.textContent = view.delivThumb.valueAsNumber + 'px';
  renderReviewCards(view, s, cards, filter);
  // 組むのは表示中の 1 つだけ: sig に delivMode が乗っているので、切り替えると必ずここを通る。
  if (thumbs) renderReviewThumbs(view, s, cards, filter);
  else renderReviewTable(view, s, cards, filter);
}

/**
 * 安いキー: DOM を組み直す理由になる「骨格」だけを持つ。判定とコメントは差分同期
 * （syncReview）で足りるので外す —— 判定を押すたびにサムネ・動画・入力中の欄が
 * 作り直される事故は、ここで止まる（#76）。
 * ただし判定フィルタが判定を見る時（判定済 / 未判定）は行が入退場するので、判定も含める。
 */
export function cheapKeyOf(s: Store, cards: Card[]): string {
  // クエリが空ならコメントと添付名は骨格に入れない（#76 の契約）: 変更してもグリッドを作り直さない。
  const withQuery = s.delivQuery.trim() !== '';
  // 判定フィルタ中とクエリ中（判定語が delivMatches に当たる）は行が入退場するので判定も含める。
  const withVerdict = s.delivVerdict !== 'all' || withQuery;
  // アーカイブ集合（成果物 id の一覧）: 明示アーカイブの変化だけ拾う。判定変更では集合が変わらず
  // syncReview のまま（#76）。
  const archived = s.deliverables.filter(d => isArchivedDeliverable(d)).map(d => d.id).sort((a, b) => a - b);
  return JSON.stringify([
    s.projectId, s.delivFilter, s.delSort, s.delivVerdict, s.delivMode, s.delivQuery, s.delCol, s.delColDir, s.delivArchiveOnly,
    archived,
    cards.map(c => [c.id, c.title, c.columnId, c.ref ?? '',
      (c.labels ?? []).filter(l => !VERDICTS.some(v => v.label === l)),
      withVerdict ? verdictOf(c) : '',
      withQuery ? s.attachments.filter(a => a.cardId === c.id).map(a => a.name).join('\u0001') : '']),
    s.deliverables.map(d => [d.id, d.cardId ?? '', d.kind, d.ref, d.title,
      withVerdict ? String(d.meta?.verdict ?? '') : '',
      withQuery ? [
        typeof d.meta?.userComment === 'string' ? d.meta.userComment : '',
        ...s.attachments.filter(a => a.deliverableId === d.id || (d.cardId != null && a.cardId === d.cardId)).map(a => a.name),
      ].join('\u0001') : '']),
  ]);
}

/** 入力中でない欄だけ今のストア値へ。打っている 1 文字を壊さない。 */
function paintComment(host: Element, value: string): void {
  const input = host.querySelector<HTMLInputElement>('.rv-body');
  if (!input || input === document.activeElement || input.value === value) return;
  input.value = value;
  input.dataset.saved = value;
}

/** 安いキーが同じ時の差分同期: セグメント・点・件数・更新版・コメントだけを今の値へ。 */
function syncReview(view: View, s: Store, cards: Card[]): void {
  paintCount(view, s, cards, s.delivFilter.trim().toLowerCase());
  const byKey = new Map(cards.map(c => [cardKey(c.projectId, c.id), c]));
  const byId = new Map(s.deliverables.map(d => [String(d.id), d]));
  // 対象の特定は data 属性: 左リスト（点だけ）・詳細行・サムネセルが同じ 1 本で済む。
  for (const host of view.deliv.querySelectorAll<HTMLElement>('[data-key], [data-did]')) {
    const card = host.dataset.key ? byKey.get(host.dataset.key) : undefined;
    const d = card ? newestLinked(s, card) : byId.get(host.dataset.did ?? '');
    if (!card && !d) continue;
    const v = card ? verdictOf(card) : deliverableVerdictOf(d as Deliverable);
    const dot = host.querySelector('.rv-dot');
    if (dot) paintDot(dot, v);
    syncSegs(host.querySelector('.rv-verdict'), v);
    paintComment(host, card && !d ? card.body ?? '' : String(d?.meta?.userComment ?? ''));
    const ver = host.querySelector('.rv-v');
    if (ver && card) ver.textContent = 'v' + card.version;
  }
  // 開いたままの成果物モーダル（稀: 開いている間は holdRender が render を止める）。
  if (dvdEl?.open) {
    const d = byId.get(dvdEl.dataset.did ?? '');
    const card = d?.cardId ? Object.values(s.cards).find(c => c.id === d.cardId) : undefined;
    if (d) {
      const v = card ? verdictOf(card) : deliverableVerdictOf(d);
      const row = dvdEl.querySelector('.dvd-vd');
      if (row) {
        row.textContent = VERDICTS.find(x => x.label === v)?.text ?? '未判定';
        row.className = 'dvd-row dvd-vd' + (v ? ' ' + v : '');
      }
      paintComment(dvdEl, String(d.meta?.userComment ?? ''));
    }
  }
}

/** 件数と判定の内訳。判定が動けばここだけが変わる。 */
function paintCount(view: View, s: Store, cards: Card[], filter: string): void {
  const tally: Record<Verdict, number> = { pass: 0, retake: 0, final: 0, spin: 0, abort: 0 };
  for (const c of cards) { const v = verdictOf(c); if (v) tally[v] += 1; }
  // 件数は絞ったあとの実数: 判定フィルタ中に「review: ラベル N 件」と言うと嘘になる。
  const scope = s.delivVerdict === 'all' ? (filter ? '' : 'review: ラベル') : s.delivVerdict === 'judged' ? '判定済' : '未判定';
  view.delivCount.textContent = (scope ? scope + ' ' : '') + cards.length + ' 件'
    + (s.delivVerdict === 'all' ? ' · 通過 ' + tally.pass + ' / 要修正 ' + tally.retake + ' / 確定 ' + tally.final + ' / 別カード ' + tally.spin + ' / 中止 ' + tally.abort : '');
}

function renderReviewCards(view: View, s: Store, cards: Card[], filter: string): void {
  paintCount(view, s, cards, filter);
  view.delivCards.textContent = '';
  if (!cards.length) {
    view.delivCards.append(el('div', 'rv-empty', noReviewCards(s, filter)));
    return;
  }
  for (const card of cards) {
    const key = cardKey(card.projectId, card.id);
    const verdict = verdictOf(card);
    const row = el('button', 'rv-card' + (rvPicked === key ? ' picked' : ''));
    row.type = 'button';
    row.dataset.key = key;
    const dot = el('span', 'rv-dot');
    paintDot(dot, verdict);
    row.append(
      dot,
      el('span', 'rv-card-t', card.title),
      el('span', 'cid', '#' + card.id),
    );
    row.title = '中央の行へスクロール';
    row.addEventListener('click', () => {
      rvPicked = key;
      for (const n of view.delivCards.querySelectorAll('.rv-card')) n.classList.toggle('picked', n === row);
      for (const cell of rvRows.values()) cell.classList.toggle('picked', cell.dataset.key === key);
      rvRows.get(key)?.scrollIntoView({ block: 'center' });
    });
    view.delivCards.append(row);
  }
}

interface ReviewTableRow extends ReviewSortRow { card?: Card; group?: OrphanGroup }

/** カード行の比較キー。成果物は表示と同じ絞込後の最新版、無ければカード自身の値。 */
function cardSortRow(s: Store, card: Card): ReviewSortRow {
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  const rep = linked.reduce<Deliverable | null>((a, d) => (!a || d.id > a.id ? d : a), null);
  return {
    title: rep?.title ?? card.title,
    cardTitle: card.title,
    col: s.columns[card.columnId]?.name ?? card.columnId,
    colIndex: s.columnOrder.indexOf(card.columnId),
    verdict: verdictOf(card),
    comment: rep ? String(rep.meta?.userComment ?? '') : (card.body ?? ''),
    updatedAt: rep ? rep.updatedAt ?? '' : card.updatedAt ?? '',
    updatedId: rep?.id ?? card.id,
  };
}

/** 孤立グループ行の比較キー。代表（最新版）の値で比べ、対象と工程は空。 */
function orphanSortRow(g: OrphanGroup): ReviewSortRow {
  const d = g.newest;
  return {
    title: d.title,
    cardTitle: '',
    col: '',
    colIndex: -1,
    verdict: deliverableVerdictOf(d),
    comment: String(d.meta?.userComment ?? ''),
    updatedAt: d.updatedAt ?? '',
    updatedId: d.id,
  };
}

function renderReviewTable(view: View, s: Store, cards: Card[], filter: string): void {
  view.delivBody.textContent = '';
  rvRows = new Map();
  const groups = orphanGroups(s);
  if (!cards.length && !groups.length) {
    const tr = el('tr');
    const td = el('td', 'rv-empty-cell', noReviewCards(s, filter));
    td.colSpan = 6;
    tr.append(td);
    view.delivBody.append(tr);
    return;
  }
  // 元順はカード行（delSort 順）→孤立行（delSort 順）。列ソートは同じ値の同値順を保つ。
  const rows: ReviewTableRow[] = [
    ...cards.map(card => ({ ...cardSortRow(s, card), card })),
    ...groups.map(group => ({ ...orphanSortRow(group), group })),
  ];
  for (const row of sortReviewRows(rows, s.delCol, s.delColDir)) {
    if (row.card) {
      const card = row.card;
      const key = cardKey(card.projectId, card.id);
      const tr = el('tr', 'rv-row' + (rvPicked === key ? ' picked' : ''));
      tr.dataset.key = key;
      const cm = bodyInput(view, card, key, newestLinked(s, card));
      tr.append(
        delivCell(s, card), whatCell(view, s, card), stageCell(s, card),
        verdictCell(view, card, key, cm), bodyCell(view, card, key, cm), updatedCell(card),
      );
      rvRows.set(key, tr);
      view.delivBody.append(tr);
    } else if (row.group) {
      view.delivBody.append(orphanRow(view, s, row.group));
    }
  }
}

/**
 * サムネ表示: フィルタ済みカードを 1 セルずつ並べる。判定とコメントは表と同じ部品
 * （verdictSegs / bodyInput）を共有する —— 二重実装にすると片方だけ直る。
 */
function renderReviewThumbs(view: View, s: Store, cards: Card[], filter: string): void {
  view.delivThumbs.textContent = '';
  rvRows = new Map();
  if (!cards.length) {
    view.delivThumbs.append(el('div', 'rv-empty', noReviewCards(s, filter)));
  }
  for (const card of cards) {
    const key = cardKey(card.projectId, card.id);
    const cell = el('div', 'rv-tc' + (rvPicked === key ? ' picked' : ''));
    cell.dataset.key = key;
    const linked = previewFor(card, s.deliverables);
    trimArchived(s, linked);
    // 表の 1 枚目と同じく、出すのは先頭 1 件だけ（残りはビューアで送れる）。
    if (linked.length) cell.append(thumbButton(linked[0], linked, 0));
    else cell.append(cardRefThumb(card) ?? el('div', 'rv-dim', '成果物なし'));
    if (archivedLinked(linked)) { cell.classList.add('archived'); cell.append(archivedChip()); }
    const title = titleButton(view, card.title, s, linked[0]);
    const name = refRow(linked[0]?.ref || card.ref || '');
    const meta = el('div', 'rv-tmeta');
    meta.append(el('span', 'chip cid', '#' + card.id));
    // 口頭ではカード番号より成果物番号で呼ぶ。カード番号のチップと混ざらないよう別クラスにする。
    if (linked[0]) meta.append(el('span', 'chip cid dcid', '成果物#' + linked[0].id));
    const run = labelValue(card, 'run:');
    if (run) meta.append(el('span', 'chip run', run));
    meta.append(el('span', 'chip', labelValue(card, 'stage:') ?? s.columns[card.columnId]?.name ?? card.columnId));
    const segs = el('div', 'rv-verdict');
    const cm = bodyInput(view, card, key, linked[0]);
    segs.append(...verdictSegs(verdictOf(card), verdictGate(view, cm, v => view.h.onVerdict(key, v))));
    cell.append(title, ...(name ? [name] : []), meta, segs, cm);
    rvRows.set(key, cell);
    view.delivThumbs.append(cell);
  }
  // 孤立成果物: どのカードのプレビューにも出ないもの。カードとは無関係なので全カードで数え、
  // フィルタにも関係なく末尾へ出す。版違いは 1 セルに束ね、出すのは最新 1 件だけ。
  for (const g of orphanGroups(s)) {
    const d = g.newest;
    const cell = el('div', 'rv-tc orphan' + (isArchivedDeliverable(d) ? ' archived' : ''));
    cell.dataset.did = String(d.id);
    if (isArchivedDeliverable(d)) cell.append(archivedChip());
    const title = titleButton(view, d.title, s, d);
    const name = refRow(d.ref);
    // 紐付けの有無に関わらず判定は書ける: 対象がカードではなく成果物自身なので、meta に持たせる。
    const segs = el('div', 'rv-verdict');
    const cm = delivCommentInput(view, d);
    segs.append(...verdictSegs(deliverableVerdictOf(d), verdictGate(view, cm, v => view.h.onDeliverableVerdict(d.id, v))));
    const badge = versBadge(g);
    const meta = el('div', 'rv-tmeta');
    meta.append(el('span', 'chip cid dcid', '成果物#' + d.id));
    // カードセルと同じく孤立セルにもコメント欄を出す（#88: #75 では表の行とモーダルだけだった）。
    cell.append(title, ...(name ? [name] : []), thumbButton(d, g.all, g.all.length - 1), ...(badge ? [badge] : []), meta, segs, attachSelect(view, s, g.all), cm);
    view.delivThumbs.append(cell);
  }
}

/** 孤立成果物: どのカードのプレビューにも出ないもの。表とサムネはこの 1 つの集合を読む。 */
function orphanDeliverables(s: Store): Deliverable[] {
  const used = new Set<number>();
  for (const c of Object.values(s.cards)) for (const d of previewFor(c, s.deliverables)) used.add(d.id);
  const dir = s.delSort === 'old' ? 1 : -1;
  const orphans: Deliverable[] = [];
  for (const d of [...s.deliverables].sort((a, b) => (a.id - b.id) * dir)) {
    if (used.has(d.id)) continue;
    orphans.push(d);
  }
  return orphans;
}

/**
 * 版違いを 1 つに束ねるキー: ref の basename（無ければタイトル）から、拡張子・括弧書き・
 * 版トークン（v1 / r2 / ver3 / version4）を落とした文字列。空になったら元の値（単独扱い）。
 */
function groupKey(d: Deliverable): string {
  const base = refName(d.ref) || d.title;
  const flat = base.replace(/\.[^.]+$/, '').replace(/[(（].*$/, '').toLowerCase().replace(/\s+/g, ' ').trim();
  let key = flat;
  for (let prev = ''; prev !== key;) {
    prev = key;
    key = key.replace(/(?:^|[_\-.\s])(?:version|ver|v|r)\d+$/, '').trim();
  }
  return key || flat || base;
}

/** 束ねたセルの 1 グループ: 出すのは最新（id 最大）、ビューアには全件を id 昇順で渡す。 */
export interface OrphanGroup { newest: Deliverable; all: Deliverable[] }

export function orphanGroups(s: Store): OrphanGroup[] {
  const byKey = new Map<string, Deliverable[]>();
  for (const d of orphanDeliverables(s)) {
    const k = groupKey(d);
    const hit = byKey.get(k);
    if (hit) hit.push(d); else byKey.set(k, [d]);
  }
  const dir = s.delSort === 'old' ? 1 : -1;
  const groups: OrphanGroup[] = [];
  for (const all of byKey.values()) {
    all.sort((a, b) => a.id - b.id);
    groups.push({ newest: all[all.length - 1], all });
  }
  // 束ねた代表（最新）の判定で絞る: 見えている行と判定が食い違わないように。
  const q = s.delivQuery.trim().toLowerCase();
  return groups.filter(g => verdictShown(deliverableVerdictOf(g.newest), s.delivVerdict))
    // アーカイブは代表（最新版）の判定で見る: 古い版だけ final でも通常表示のまま。
    .filter(g => archiveShown(isArchivedDeliverable(g.newest), s.delivArchiveOnly))
    // 検索は版グループ単位: どの版が当たっても、束の代表（最新）を 1 行だけ出す。
    .filter(g => !q || g.all.some(d => delivMatches(d, cardTitleOf(s, d), q)
      || s.attachments.some(a => a.deliverableId === d.id && a.name.toLowerCase().includes(q))))
    .sort((a, b) => (a.newest.id - b.newest.id) * dir);
}

/** 「最新 · 全N件」: 版違いを束ねたセルにだけ、代表が最新であることを言うバッジ。 */
function versBadge(g: OrphanGroup): HTMLElement | null {
  return g.all.length > 1 ? el('span', 'chip rv-vers', '最新 · 全' + g.all.length + '件') : null;
}

/**
 * 成果物タイトル: 押すと成果物ダイアログを開くボタン。成果物が無いカードは押す先が無いので
 * 今までどおりの div。行の選択（picked）は親の click に任せるため、伝播は止めない。
 */
function titleButton(view: View, text: string, s: Store, d?: Deliverable): HTMLElement {
  if (!d) {
    const div = el('div', 'rv-title', text);
    div.title = text;
    return div;
  }
  const open = el('button', 'rv-title rv-topen', text);
  open.type = 'button';
  open.title = text;
  open.addEventListener('click', () => showDeliverableDialog(view, s, d));
  return open;
}

/**
 * 詳細表の孤立成果物 1 行（グループ最新）。カードが無いので、コメントはカードの body ではなく
 * 成果物自身の meta.userComment に書く（#75/#112）。紐付け select は工程セル、更新セルは成果物 id。
 */
function orphanRow(view: View, s: Store, g: OrphanGroup): HTMLElement {
  const d = g.newest;
  const tr = el('tr', 'rv-row rv-orphan');
  tr.dataset.did = String(d.id);
  const deliv = el('td', 'rv-deliv');
  deliv.append(thumbButton(d, g.all, g.all.length - 1, true));
  const what = el('td', 'rv-what');
  what.append(titleButton(view, d.title, s, d));
  if (isArchivedDeliverable(d)) what.append(archivedChip());
  const name = refRow(d.ref);
  if (name) what.append(name);
  what.append(el('span', 'chip cid', '#' + d.id));
  const badge = versBadge(g);
  if (badge) what.append(badge);
  what.append(archiveButton(view, d), deleteButton(view, d));
  const stage = el('td', 'rv-stage');
  stage.append(el('span', 'chip', '未紐付け'), attachSelect(view, s, g.all));
  const verdict = el('td', 'rv-verdict');
  const cmInput = delivCommentInput(view, d);
  verdict.append(...verdictSegs(deliverableVerdictOf(d), verdictGate(view, cmInput, v => view.h.onDeliverableVerdict(d.id, v))));
  const cm = el('td');
  cm.append(cmInput);
  cm.classList.add('rv-cm');
  const upd = el('td', 'rv-upd');
  upd.append(el('span', 'cid', '#' + d.id));
  tr.append(deliv, what, stage, verdict, cm, upd);
  return tr;
}

/**
 * ref のファイル名: 絶対パス・相対パス・URL のどれでも最後の '/' 以降。口頭の伝達はこの名前で
 * 行われる（「#111 xxx.mp4」）ので、セルに出しておくと探さずに済む。
 */
function refName(ref: string): string {
  return (ref ?? '').trim().split(/[\\/]/).filter(Boolean).pop() ?? '';
}

/** ファイル名の 1 行。長い名前は省略し、全文は title に逃がす。 */
function refRow(ref: string): HTMLElement | null {
  const name = refName(ref);
  if (!name) return null;
  const row = el('div', 'rv-fname', name);
  row.title = name;
  return row;
}

/**
 * 孤立成果物をカードへ: cardId 無しで deliverable された行は判定欄の出ない孤立セルになる。
 * ここで紐付けると、次の描画ではカードセル側（判定つき）に現れる。
 */
function attachSelect(view: View, s: Store, targets: readonly Deliverable[]): HTMLSelectElement {
  const sel = el('select', 'rv-attach');
  sel.setAttribute('aria-label', 'カードに紐付け');
  const ph = el('option', undefined, 'カードに紐付け…');
  ph.value = '';
  sel.append(ph);
  for (const c of Object.values(s.cards).sort((a, b) => a.id - b.id)) {
    const o = el('option', undefined, '#' + c.id + ' ' + c.title);
    o.value = String(c.id);
    sel.append(o);
  }
  sel.addEventListener('change', () => {
    const id = Number(sel.value);
    if (sel.value && Number.isFinite(id)) view.h.onAttachDeliverable(targets.map(t => t.id), id);
  });
  return sel;
}

/**
 * プレビューに出す成果物。cardId の紐付けが正で、無いときだけ run: の値（無ければタイトル）を
 * ref/title に含む 1 件で代用する —— 紐付けを省いたカードでも成果物が見えるように。
 */
function previewFor(card: Card, deliverables: Deliverable[]): Deliverable[] {
  // 詳細表の添付は左が最新（#101）。表紙・モーダルの起点・サムネの 1 枚も同じ先頭を読む。
  const linked = deliverables.filter(d => d.cardId === card.id).sort((a, b) => b.id - a.id);
  if (linked.length) return linked;
  const v = (labelValue(card, 'run:') ?? card.title).toLowerCase();
  const hit = v ? deliverables.find(d => d.ref.toLowerCase().includes(v) || d.title.toLowerCase().includes(v)) : undefined;
  return hit ? [hit] : [];
}

/** 表示側のアーカイブ絞り込み: オフは通常だけ、オンはアーカイブだけ。 */
function trimArchived(s: Store, list: Deliverable[]): Deliverable[] {
  for (let i = list.length - 1; i >= 0; i--) {
    if (!archiveShown(isArchivedDeliverable(list[i]), s.delivArchiveOnly)) list.splice(i, 1);
  }
  return list;
}

/** カード行の最新版（表紙と同じ規則）。コメントの読み書きはこの 1 件だけ。 */
function newestLinked(s: Store, card: Card): Deliverable | undefined {
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  return linked[0];
}

/**
 * 成果物が 1 件も無いカードの最後の拠り所: カード自身の ref を成果物と同じ見た目で 1 枚だけ出す
 * （previewFor は成果物一覧のまま——ref は成果物ではないので混ぜない）。
 */
function cardRefThumb(card: Card): HTMLElement | null {
  const ref = (card.ref ?? '').trim();
  if (!ref) return null;
  const src = cardRefFileSrc(card.projectId, card.id);
  const open = el('button', 'rv-thumb');
  open.type = 'button';
  open.title = card.title;
  const kind = kindOf(ref);
  const video = kind === 'video';
  if (kind === 'image') {
    const img = el('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = src;
    img.alt = card.title;
    open.append(img);
  } else if (video) {
    open.append(videoThumb(src));
    open.title = card.title + '（ダブルクリックで拡大）';
  } else if (kind === 'html' || kind === 'pdf') {
    // カードの ref には /view が無い（生の text/markdown は iframe で描けず落ちてくる）ので md は札のまま。
    embedThumb(open, src, kind === 'html');
  } else {
    open.append(el('span', 'chip kind', 'ref'));
  }
  const name = ref.split(/[\\/]/).pop() || ref;
  open.addEventListener(video ? 'dblclick' : 'click',
    () => theViewer().open([{ title: card.title, name, fileSrc: src, viewSrc: src }], 0));
  return open;
}

/** 読み込みの契機: マウス、キーボード、タップ。どれか 1 回で足りる。 */
const VLOAD_EVENTS = ['pointerenter', 'focusin', 'click'] as const;

/**
 * 一度描いた頭フレーム（src → dataURL）。再描画・スクロールでポスターが消えないよう DOM ではなく
 * モジュールに持つ。描いた後は <video> を捨てる（生きている動画要素が多いほど描画が重い。#74）
 */
const POSTERS = new Map<string, string>();

const posterImg = (url: string): HTMLImageElement => {
  const img = el('img', 'rv-poster');
  img.src = url;
  img.alt = '';
  return img;
};

/** 32x18 の縮小フレームの平均輝度。canvas が汚染されていれば null（呼び元でフォールバック）。 */
function frameLuma(vid: HTMLVideoElement): number | null {
  try {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 18;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(vid, 0, 0, c.width, c.height);
    return meanLuma(ctx.getImageData(0, 0, c.width, c.height).data);
  } catch {
    return null;
  }
}

/** 頭（黒フレームを避けた候補）を canvas に描いて POSTERS へ入れ、video をポスターに差し替える。 */
function shootPoster(vid: HTMLVideoElement, src: string): void {
  try {
    const w = Math.min(320, vid.videoWidth);
    if (!w) return; // フレームがまだ無い: 従来どおり video のまま
    const c = document.createElement('canvas');
    c.width = w;
    c.height = Math.round(vid.videoHeight * (w / vid.videoWidth));
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.7); // 汚染された canvas はここで throw
    POSTERS.set(src, url);
    vid.replaceWith(posterImg(url)); // video は DOM から外れ描画アンロード。元ファイルは HTTP キャッシュに残る
  } catch {
    /* 描けない（CODEC / canvas 汚染）: 何もしない = 従来の video 表示 */
  }
}

/** ポスターを押したらキャッシュから即再生し、終了後も最終フレームのまま残す（開いた動画はひらきっぱなし）。 */
function playPoster(wrap: HTMLElement, src: string): void {
  const still = wrap.querySelector('.rv-poster');
  const url = POSTERS.get(src);
  if (!still || !url) return; // 初回読込中の <video> は自前の controls に任せる
  const vid = el('video');
  vid.src = src;
  vid.controls = true;
  vid.autoplay = true;
  vid.playsInline = true;
  vid.addEventListener('click', e => e.stopPropagation());
  still.replaceWith(vid);
  void vid.play().catch(() => {}); // 自動再生を断られても controls から再生できる
}

/**
 * 動画のサムネ: 初期表示では 1 バイトも読まない（全セルが metadata を読むと固まる）。
 * 実 URL は data-src に置き、ホバー・フォーカス・クリックのどれか 1 回で src を付けて読む。
 * 1 回描いたら POSTERS のポスター画像に置き換え、以降はそれを即座に出す（#74）。
 * 未読込の間は暗い面に再生の三角を出す（CSS、絵文字は使わない）。拡大はダブルクリック。
 * クリックの聞き役はラッパー側に置く —— video を img に差し替えてもハンドラは死なない（#58 / #74）。
 * `inline` が true なのはサムネ表示（1 クリックでその場で再生する側）だけ。詳細表は開く導線しか持たない。
 */
function videoThumb(src: string, inline = true): HTMLElement {
  const wrap = el('span', 'rv-vwrap');
  wrap.dataset.src = src;
  const cached = POSTERS.get(src);
  if (cached) {
    wrap.append(posterImg(cached)); // 2 回目以降は video 要素を作らない
  } else {
    const vid = el('video');
    vid.playsInline = true;
    vid.preload = 'none';
    vid.dataset.src = src;
    wrap.append(vid, el('span', 'rv-vplay'));
    const load = (): void => {
      const url = vid.dataset.src;
      if (!url) return; // 2 回目以降は合図ごと外れている
      vid.src = url;
      if (inline) vid.controls = true;
      // preload=auto: ポスターを描くには最初のフレームまで届く必要がある（描いたら video は捨てる）。
      vid.preload = 'auto';
      vid.load();
      wrap.querySelector('.rv-vplay')?.remove();
      for (const ev of VLOAD_EVENTS) wrap.removeEventListener(ev, load);
      if (inline) vid.addEventListener('click', e => e.stopPropagation());
      vid.addEventListener('loadeddata', () => {
        const times = posterCandidates(vid.duration);
        if (!times.length) {
          shootPoster(vid, url);
          return;
        }
        let i = 0;
        // 黒フレームを避ける: 候補ごとに明るさを測り、14 を超えたら即採用。全部暗ければ最後を使う。
        const tryNext = (): void => {
          if (i >= times.length) return;
          const t = times[i++]!;
          const last = i === times.length;
          vid.addEventListener('seeked', () => {
            const luma = frameLuma(vid);
            if (luma === null || luma > 14 || last) {
              shootPoster(vid, url);
              return;
            }
            tryNext();
          }, { once: true });
          vid.currentTime = t;
        };
        tryNext();
      }, { once: true });
    };
    for (const ev of VLOAD_EVENTS) wrap.addEventListener(ev, load);
  }
  if (inline) wrap.addEventListener('click', () => playPoster(wrap, src));
  return wrap;
}

/**
 * ページ文書（md / html / pdf）のサムネ: iframe をセルいっぱいに敷き、CSS で縮小する。
 * 実 URL は data-src に置き、動画と同じ 3 つの契機で 1 回だけ読む。iframe は pointer-events:none
 * なので契機はボタン側で受ける。sandbox="" はページのスクリプトを丸ごと止める。
 * （pdf は sandbox 付きだとビューアが描けない —— viewer.ts:141 と同じ理由。）
 */
function embedThumb(host: HTMLElement, src: string, sandbox: boolean): void {
  const fr = el('iframe', 'rv-emb');
  fr.dataset.src = src;
  fr.loading = 'lazy';
  fr.tabIndex = -1;
  if (sandbox) fr.setAttribute('sandbox', '');
  const load = (): void => {
    const url = fr.dataset.src;
    if (!url) return; // 2 回目以降は合図ごと外れている
    fr.src = url;
    for (const ev of VLOAD_EVENTS) host.removeEventListener(ev, load);
  };
  for (const ev of VLOAD_EVENTS) host.addEventListener(ev, load);
  host.append(fr);
}

/** 成果物 1 件のサムネ: 画像は img、動画は videoThumb、md / html / pdf は縮小 iframe、それ以外は kind の札。 */
function thumbButton(d: Deliverable, list: readonly Deliverable[], index: number, oneClick = false): HTMLElement {
  const open = el('button', 'rv-thumb');
  open.type = 'button';
  open.title = d.title;
  const src = deliverableFileSrc(d.projectId, d.id);
  const kind = kindOf(d.ref);
  const video = kind === 'video';
  // 実マウスでは、読み込まれた <video controls> が実クリックを食べて document まで届かない。
  // 詳細表（1 クリックで開く側）だけ video をポインタ透過にして、クリックをボタンへ通す。
  if (oneClick && video) open.classList.add('rv-vq');
  if (kind === 'image') {
    const img = el('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = src;
    img.alt = d.title;
    open.append(img);
  } else if (video) {
    // 詳細行（oneClick）はインライン再生しない: 最初のフレーム 1 枚をビューアへの入口にする。
    open.append(videoThumb(src, !oneClick));
    open.title = d.title + (oneClick ? '（クリックで拡大）' : '（ダブルクリックで拡大）');
  } else if (kind === 'markdown') {
    // サーバーが描いた /view をそのまま縮める: ブラウザ側に 2 つ目の md レンダラを持たない。
    embedThumb(open, deliverableViewSrc(d.projectId, d.id), true);
  } else if (kind === 'html') {
    embedThumb(open, src, true);
  } else if (kind === 'pdf') {
    embedThumb(open, src, false);
  } else {
    open.append(el('span', 'chip kind', d.kind));
  }
  // 詳細表のセルは小さく、動画はダブルクリックを狙えない: 表の行だけ 1 回で開く。サムネ表示は
  // 従来どおり（動画=ダブルクリック、それ以外=1クリック）。読み込み済みの動画は自分で click を
  // 止めるので、capture で受ける（oneClick がそのまま capture 指定を兼ねる）。
  open.addEventListener(oneClick ? 'click' : video ? 'dblclick' : 'click',
    () => theViewer().open(deliverableItems(list), index), oneClick);
  return open;
}

/** 成果物: 表でもサムネでも同じボタンを並べる（先頭の 1 件が表紙）。 */
function delivCell(s: Store, card: Card): HTMLElement {
  const td = el('td', 'rv-deliv');
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  // 紐付けも run: の一致も無いときだけ、カード自身の ref を表紙にする。
  if (!linked.length) { td.append(cardRefThumb(card) ?? el('span', 'rv-dim', '成果物なし')); return td; }
  for (const [i, d] of linked.entries()) td.append(thumbButton(d, linked, i, true));
  return td;
}

function whatCell(view: View, s: Store, card: Card): HTMLElement {
  const td = el('td', 'rv-what');
  // カード行が指すのは、この行の表紙になっている成果物（無ければ押す先なし = 素の div）。
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  td.append(titleButton(view, card.title, s, linked[0]));
  if (archivedLinked(linked)) td.append(archivedChip());
  const run = labelValue(card, 'run:');
  if (run) td.append(el('span', 'chip run', run));
  return td;
}

function stageCell(s: Store, card: Card): HTMLElement {
  const td = el('td', 'rv-stage');
  td.append(el('span', 'chip', labelValue(card, 'stage:') ?? s.columns[card.columnId]?.name ?? card.columnId));
  return td;
}

/**
 * セグメントの見た目はここだけが書く（生成時と差分同期で二重管理にしない）。
 * 押した時の現在値は DOM が持つ: 同期で .on が移っても closure が古くならない。
 */
function paintSeg(b: HTMLButtonElement, v: { label: Verdict; text: string }, on: boolean): void {
  b.classList.toggle('on', on);
  for (const l of VERDICTS) b.classList.toggle(l.label, on && l.label === v.label);
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'もう一度押すと判定を外す' : v.text + ' にする';
}

/**
 * セグメントは排他: 押すと自分だけが残り、もう一度押すと外れる。
 * 対象（カード / 孤立成果物）で保存先が違うので、押された値を pick に渡すだけにする。
 */
function verdictSegs(active: Verdict | null, pick: (v: Verdict | null) => void): HTMLButtonElement[] {
  return VERDICTS.map(v => {
    const b = el('button', 'rv-seg', v.text);
    b.type = 'button';
    paintSeg(b, v, active === v.label);
    b.addEventListener('click', () => pick(b.classList.contains('on') ? null : v.label));
    return b;
  });
}

/**
 * 要修正・中止は理由が本体: コメントが空なら判定を書かず、コメント欄へフォーカスして促す（#104）。
 * 通過・確定はコメント無しで押せる。
 */
function verdictGate(view: View, input: HTMLInputElement, pick: (v: Verdict | null) => void): (v: Verdict | null) => void {
  return v => {
    if (needsComment(v) && !input.value.trim()) {
      input.focus();
      input.classList.add('need-cm');
      showToast(view, (VERDICTS.find(x => x.label === v)?.text ?? '') + 'はコメントを書いてから');
      return;
    }
    pick(v);
  };
}

/** アーカイブ済みの目印: 表の行・サムネセル・モーダルの 3 箇所で同じチップを使う。 */
function archivedChip(): HTMLElement {
  return el('span', 'rv-archchip', 'アーカイブ済み');
}

/** 紐付く成果物の代表（最新版 = id 最大）がアーカイブ済みか。孤児グループの newest と同じ規則。 */
function archivedLinked(list: Deliverable[]): boolean {
  if (!list.length) return false;
  return isArchivedDeliverable(list.reduce((a, b) => (b.id > a.id ? b : a)));
}

/** 明示アーカイブの切り替えボタン: 判定セグメントと紛れない小さなピル。 */
function archiveButton(view: View, d: Deliverable): HTMLButtonElement {
  const on = isArchivedDeliverable(d);
  const b = el('button', 'rv-arch' + (on ? ' on' : ''), on ? '戻す' : 'アーカイブ');
  b.type = 'button';
  b.title = on ? 'アーカイブから戻す' : '一覧からアーカイブする';
  b.addEventListener('click', ev => {
    ev.stopPropagation();
    view.h.onDeliverableArchive(d.id, !on);
  });
  return b;
}

/** 成果物の削除ボタン: 確認してから既存の削除処理へ。dialog では閉じてから消す。 */
function deleteButton(view: View, d: Deliverable, close?: () => void): HTMLButtonElement {
  const b = el('button', 'rv-arch rv-delr', '削除');
  b.type = 'button';
  b.title = '成果物を削除する';
  b.addEventListener('click', ev => {
    ev.stopPropagation();
    if (!window.confirm(`成果物 #${d.id} を削除する？`)) return;
    close?.();
    view.h.onDeleteDeliverable(d.projectId, d.id);
  });
  return b;
}

/** セグメント群 1 つ分を今の値へ（.on の付け替えだけ。ボタンは作り直さない）。 */
function syncSegs(host: Element | null, active: Verdict | null): void {
  if (!host) return;
  const segs = host.querySelectorAll<HTMLButtonElement>('.rv-seg');
  VERDICTS.forEach((v, i) => { const b = segs[i]; if (b) paintSeg(b, v, active === v.label); });
}

/** 左リストの点: 判定の有無を class 1 個（none か 5 値）で表す。 */
function paintDot(dot: Element, v: Verdict | null): void {
  for (const l of VERDICTS) dot.classList.remove(l.label);
  dot.classList.toggle('none', !v);
  if (v) dot.classList.add(v);
}

function verdictCell(view: View, card: Card, key: CardKey, cm: HTMLInputElement): HTMLElement {
  const td = el('td', 'rv-verdict');
  td.append(...verdictSegs(verdictOf(card), verdictGate(view, cm, v => view.h.onVerdict(key, v))));
  return td;
}

/**
 * コメント欄の本体（カード / 孤立成果物で共有）。送った値は element に持たせる: Enter の後に blur が
 * 続けて発火しても 2本目の PATCH は出ない（古い version で 409 になっていた）。変わっていない値を
 * PATCH すると、要らない version を 1 つ進めて他の編集を 409 にする。
 */
function commentInput(value: string, label: string, save: (text: string) => void): HTMLInputElement {
  const input = el('input', 'rv-body');
  input.value = value;
  input.placeholder = 'コメント（Enter か欄外クリックで保存）';
  input.setAttribute('aria-label', label);
  input.dataset.saved = value;
  const commit = (): void => {
    if (input.value === input.dataset.saved) return;
    input.dataset.saved = input.value;
    save(input.value);
  };
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } });
  input.addEventListener('blur', commit);
  input.addEventListener('input', () => input.classList.remove('need-cm'));
  return input;
}

/** カード行のコメント = 最新版の meta.userComment。成果物が無い行だけ body に戻す。 */
function bodyInput(view: View, card: Card, key: CardKey, d?: Deliverable): HTMLInputElement {
  if (d) return delivCommentInput(view, d);
  return commentInput(card.body ?? '', '#' + card.id + ' のコメント', text => view.h.onComment(key, text));
}

/** 成果物のコメント = その版の meta.userComment（#75/#112）。 */
function delivCommentInput(view: View, d: Deliverable): HTMLInputElement {
  return commentInput(String(d.meta?.userComment ?? ''), '成果物#' + d.id + ' のコメント',
    text => view.h.onDeliverableComment(d.id, text));
}

function bodyCell(view: View, card: Card, key: CardKey, cm: HTMLInputElement): HTMLElement {
  const td = el('td', 'rv-cm');
  td.append(cm);
  return td;
}
function updatedCell(card: Card): HTMLElement {
  const td = el('td', 'rv-upd');
  td.append(el('span', 'cid', '#' + card.id), el('span', 'rv-v', 'v' + card.version));
  return td;
}

/** ISO の日時を、盤面の他の日時と同じ MM-DD HH:mm で（サーバーが返す文字列のまま、UTC 表記）。 */
function atText(iso: string): string {
  return iso.slice(5, 16).replace('T', ' ');
}

/** イベント 1 件の行。右ペインと成果物ダイアログの履歴が同じ見た目を共有する。 */
function eventRow(e: TimelineEvent): HTMLElement {
  const pl = (e.payload ?? {}) as { version?: number; patches?: string[]; changed?: string[] };
  const fields = pl.patches ?? pl.changed ?? [];
  const row = el('div', 'rv-ev-row');
  row.append(el('span', 'rv-ev-k', e.kind));
  // entityId は 'projectId#id'。'#' が無いイベント（loop 等）には番号を出さない。
  if (e.entityId.includes('#')) {
    row.append(el('span', 'cid', '#' + e.entityId.slice(e.entityId.lastIndexOf('#') + 1)));
  }
  if (typeof pl.version === 'number') row.append(el('span', 'rv-v', 'v' + pl.version));
  if (fields.length) row.append(el('span', 'rv-ev-f', fields.join(' ')));
  if (e.actor) row.append(el('span', 'rv-ev-a', e.actor));
  row.append(el('span', 'rv-ev-at', atText(e.at)));
  return row;
}

/** イベントドロワー: timeline 全種（loop.tick だけ防御で除外）を新しい順に最大100件。 */
function renderEvents(view: View, s: Store): void {
  if (s.pane !== 'events') return;
  const events = s.timeline
    .filter(e => e.kind !== 'loop.tick')
    .sort((a, b) => (a.at === b.at ? (b.seq ?? 0) - (a.seq ?? 0) : a.at < b.at ? 1 : -1))
    .slice(0, 100);
  const sig = '#' + events.map(e => [e.seq ?? 0, e.kind, e.at].join(':')).join('|');
  if (view.evSig === sig) return;
  view.evSig = sig;
  view.evBody.textContent = '';
  if (!events.length) { view.evBody.append(el('div', 'rv-empty', 'イベントなし')); return; }
  for (const e of events) view.evBody.append(eventRow(e));
}


/** 版グループの全件（新しい順）。ダイアログの「版」欄は最新が先頭。 */
function versionsOf(s: Store, d: Deliverable): Deliverable[] {
  // カード紐付けは「そのカードの全添付」を版一覧にする（ファイル名の版トークンに依らない。#101）。
  const same = d.cardId != null
    ? s.deliverables.filter(o => o.cardId === d.cardId)
    : s.deliverables.filter(o => groupKey(o) === groupKey(d));
  return same.sort((a, b) => b.id - a.id);
}

/** その成果物のイベントだけ。右ペインと同じ整形を、履歴として古い順に並べる。 */
function deliverableEventsOf(s: Store, id: number): TimelineEvent[] {
  return s.timeline
    .filter(e => e.entityType === 'deliverable' && e.entityId.slice(e.entityId.lastIndexOf('#') + 1) === String(id))
    .sort((a, b) => (a.at === b.at ? (a.seq ?? 0) - (b.seq ?? 0) : a.at < b.at ? -1 : 1));
}

/** ダイアログの 1 節: 見出し + 中身（組めなかったものは渡さない）。 */
function dvdSection(label: string, ...nodes: (HTMLElement | null)[]): HTMLElement {
  const sec = el('div', 'dvd-sec');
  sec.append(el('div', 'dvd-lab', label));
  for (const n of nodes) if (n) sec.append(n);
  return sec;
}

/** 成果物ダイアログは viewer / detail と同じく 1 枚を使い回す（描画のたびに作らない）。 */
function deliverableDialog(): HTMLDialogElement {
  const dl = el('dialog', 'dvd');
  dl.append(el('div', 'dvd-body'));
  // Esc と背景クリックは既存の viewer / detail に揃える。
  dl.addEventListener('cancel', ev => { ev.preventDefault(); dl.close(); });
  dl.addEventListener('click', ev => { if (ev.target === dl) dl.close(); });
  // 閉じたら中の動画を止める（外すだけだと音が残る）。
  dl.addEventListener('close', () => stopMedia(dl));
  document.body.append(dl);
  return dl;
}

let dvdEl: HTMLDialogElement | null = null;
const deliverableDlg = (): HTMLDialogElement => (dvdEl ??= deliverableDialog());

/**
 * モーダル内プレビュー（#58）: 表示中の版をその場で描き、押すとビューアで開く。
 * 種別の見分けと部品は viewer の mediaBox をそのまま借りる（2 つ目の描画器を作らない）。
 * 自動再生はしない。動画の再生・シークだけは動画自身に残す（controls の操作で開いては使えない）。
 */
/** 動画のネイティブ コントロール帯の高さ。この帯のクリックだけは再生・シークに譲る。 */
const DVD_CTRL_BAND = 48;

function dvdPreview(d: Deliverable): HTMLElement {
  const pv = el('div', 'dvd-prev');
  pv.title = '押すとビューアで拡大';
  // #60: プレビューできない種別は 16:9 の空箱を出さない。64px の帯にして開く導線だけ残す。
  if (kindOf(d.ref) === 'other') {
    pv.classList.add('no');
    pv.append(el('span', undefined, 'プレビューなし（押すとビューアで開く）'));
  } else {
    pv.append(mediaBox(deliverableItems([d])[0], false));
  }
  // 押すのは div なので、キーボードの導線は自前で持つ（role=button + Enter/Space）。
  const open = (): void => theViewer().open(deliverableItems([d]), 0);
  pv.tabIndex = 0;
  pv.setAttribute('role', 'button');
  pv.setAttribute('aria-label', 'ビューアで拡大');
  pv.addEventListener('click', ev => {
    // 動画のコントロール帯だけは素通し: 映像面のクリックはビューアで拡大する。
    if (ev.target instanceof HTMLVideoElement && ev.clientY > ev.target.getBoundingClientRect().bottom - DVD_CTRL_BAND) return;
    open();
  });
  pv.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
  return pv;
}

/**
 * 成果物 1 件の素性・紐付け・版・履歴・判定を 1 枚で見せる。サムネは小さく、表の行からは
 * 何が何だか分からない —— という実機の声への答え。中身は開いた瞬間の store から組む。
 */
function showDeliverableDialog(view: View, s: Store, d: Deliverable): void {
  const dl = deliverableDlg();
  dl.dataset.did = String(d.id);
  const box = dl.querySelector('.dvd-body') as HTMLElement;
  stopMedia(box);
  box.textContent = '';
  const close = el('button', 'dvd-x', '×');
  close.type = 'button';
  close.setAttribute('aria-label', '閉じる');
  close.addEventListener('click', () => dl.close());
  const head = el('div', 'dvd-h');
  head.append(el('h2', 'dvd-t', d.title), close);
  box.append(head);

  const chips = el('div', 'dvd-chips');
  chips.append(el('span', 'chip kind', d.kind), el('span', 'chip cid dcid', '成果物#' + d.id));
  if (isArchivedDeliverable(d)) chips.append(archivedChip());
  box.append(dvdSection('ファイル', refRow(d.ref) ?? el('div', 'dvd-file', d.ref), chips,
    el('div', 'dvd-at', '追加 ' + atText(d.createdAt))));
  // プレビューはファイル欄の直下: 何を見ているかを、紐付けや版より先に出す（#58）。
  box.append(dvdPreview(d));

  const card = d.cardId ? Object.values(s.cards).find(c => c.id === d.cardId) ?? null : null;
  box.append(dvdSection('紐付け先',
    el('div', 'dvd-row', card ? '#' + card.id + ' ' + card.title : '未紐付け')));

  // 版: 同じグループを新しい順に。押すとその版のダイアログに差し替わる（読み直し不要）。
  const vers = versionsOf(s, d);
  const vbox = el('div', 'dvd-vers');
  vers.forEach((o, i) => {
    const row = el('button', 'dvd-row dvd-ver' + (o.id === d.id ? ' on' : ''), '#' + o.id + ' ' + (refName(o.ref) || o.title));
    row.type = 'button';
    row.title = atText(o.createdAt);
    row.append(el('span', 'dvd-at', atText(o.createdAt)));
    if (i === 0) row.append(el('span', 'chip rv-vers', '最新'));
    const agent = String(o.meta?.comment ?? '').trim();
    if (agent) row.append(el('span', 'dvd-vcm dvd-acm', 'エージェント: ' + agent));
    const user = String(o.meta?.userComment ?? '').trim();
    if (user) row.append(el('span', 'dvd-vcm dvd-ucm', 'ユーザー: ' + user));
    row.addEventListener('click', () => { if (o.id !== d.id) showDeliverableDialog(view, s, o); });
    vbox.append(row);
  });
  box.append(dvdSection('版 · 全' + vers.length + '件', vbox));

  const evs = deliverableEventsOf(s, d.id);
  const evbox = el('div', 'rv-ev dvd-ev');
  if (evs.length) for (const e of evs) evbox.append(eventRow(e));
  else evbox.append(el('div', 'rv-empty', '履歴なし'));
  box.append(dvdSection('履歴', evbox));

  // 判定とコメントは対象に従う: カードがあるならカードの判定/コメント、孤立なら成果物の meta。
  const vd = card ? verdictOf(card) : deliverableVerdictOf(d);
  box.append(dvdSection('判定',
    el('div', 'dvd-row dvd-vd' + (vd ? ' ' + vd : ''), VERDICTS.find(v => v.label === vd)?.text ?? '未判定')));
  const archive = archiveButton(view, d);
  archive.addEventListener('click', () => dl.close());
  const acts = el('div', 'dvd-acts');
  acts.append(archive, deleteButton(view, d, () => dl.close()));
  box.append(dvdSection('アーカイブ', acts));
  // コメントは選択中の版 d の userComment（版クリックで d が切り替わるので旧版にも書ける）。
  box.append(dvdSection('コメント', delivCommentInput(view, d)));

  if (!dl.open) dl.showModal();
  box.scrollTop = 0;
}


function renderFocus(view: View, s: Store): void {
  view.focus.hidden = !s.focus || !s.projectId;
  if (!view.focus.hidden) {
    const ready = readyCards(s);
    const sig = [s.projectId, ...ready.map(c => `${c.id}:${c.version}:${c.title}:${c.priority}:${c.owner ?? ''}:${c.due ?? ''}`)].join('|');
    view.focusCount.textContent = String(ready.length);
    if (view.focusSig !== sig) {
      view.focusSig = sig;
      const els: HTMLElement[] = [];
      for (const card of ready) {
        const key = cardKey(card.projectId, card.id);
        let row = view.focusRows.get(key);
        if (!row) { row = focusRow(key, view.h); view.focusRows.set(key, row); }
        const prioEl = row.querySelector('.prio') as HTMLElement;
        prioEl.textContent = 'p' + card.priority;
        prioEl.hidden = card.priority === 0;
        (row.querySelector('.cid') as HTMLElement).textContent = `#${card.id}`;
        (row.querySelector('.title') as HTMLElement).textContent = card.title;
        const meta = row.querySelector('.meta') as HTMLElement;
        meta.textContent = '';
        meta.append(el('span', 'chip', s.columns[card.columnId]?.name ?? card.columnId));
        // ラベル・本文: ボードのカードと同じ情報量でないと、焦点の面で「どれをやるか」を決められない（#62）。
        for (const label of card.labels ?? []) meta.append(el('span', 'chip', label));
        if (card.owner) meta.append(el('span', 'chip owner', `@${card.owner}`));
        if (card.due) meta.append(el('span', 'chip', `due ${card.due}`));
        const progress = acceptanceProgress(card.body);
        if (progress.total) meta.append(el('span', 'chip acc', `☑ ${progress.done}/${progress.total}`));
        const bodyEl = row.querySelector('.body') as HTMLElement;
        bodyEl.textContent = bodyExcerpt(card.body);
        bodyEl.hidden = bodyEl.textContent === '';
        fillMoves(row.querySelector('.moves') as HTMLElement, card, s, key, view.h);
        row.classList.toggle('pending', s.pending.has(key));
        els.push(row);
      }
      keyedDiff(view.focusList, els);
    }
    view.focusEmpty.hidden = ready.length > 0;
  }
  const staleRows: CardKey[] = [];
  const live = new Set(s.focus && s.projectId ? readyCards(s).map(c => cardKey(c.projectId, c.id)) : []);
  for (const key of view.focusRows.keys()) if (!live.has(key)) staleRows.push(key);
  for (const key of staleRows) {
    view.focusRows.get(key)?.remove();
    view.focusRows.delete(key);
  }
}

// #16/#19: the board and the card dialog share one viewer, made on first use. The dialog lives in
// the top layer, so Esc closes it and leaves whatever was behind it open.
const theViewer = sharedViewer;
// ---------------------------------------------------------------- v2 surfaces

function renderSearch(view: View, s: Store): void {
  const hits = s.hits;
  view.qres.hidden = hits === null;
  if (hits === null) return;
  const sig = `${s.searchAll}|${hits.map(h => `${h.projectId}:${h.type}:${h.id}:${h.title}`).join('\u0001')}`;
  if (view.qres.dataset.sig === sig) return;
  view.qres.dataset.sig = sig;
  view.qres.textContent = '';
  if (!hits.length) {
    view.qres.append(el('div', 'p-empty', '該当なし'));
    return;
  }
  for (const hit of hits) {
    const row = el(hit.type === 'card' ? 'button' : 'div', 'q-hit');
    row.setAttribute('role', 'option');
    if (row instanceof HTMLButtonElement) {
      row.type = 'button';
      row.addEventListener('click', () => view.h.onOpenHit(hit));
    }
    const top = el('div', 'q-h');
    top.append(el('span', 'q-type', hit.type === 'card' ? 'カード' : '成果物'), el('span', 'cid', `#${hit.id}`));
    // 全板: the hit's board is the only thing that tells two #12s apart, so name it.
    if (s.searchAll) {
      const name = s.projects.find(x => x.slug === hit.projectId)?.name ?? hit.projectId;
      const onBoard = hit.projectId === s.projectId;
      top.append(el('span', onBoard ? 'chip' : 'chip other-board', name));
    }
    if (hit.columnId && hit.projectId === s.projectId) {
      top.append(el('span', 'chip', s.columns[hit.columnId]?.name ?? hit.columnId));
    }
    const title = el('div', 'q-title', hit.title);
    row.append(top, title);
    if (hit.snippet && hit.snippet !== hit.title) row.append(el('div', 'q-snip', hit.snippet));
    view.qres.append(row);
  }
  view.qres.append(el('div', 'q-hint', '↑↓ 移動 · Enter 開く · Esc 閉じる'));
}

const LEVEL_LABEL: Record<NotificationLevel, string> = { danger: '危険', warn: '警告', info: '情報' };
const LEVELS: NotificationLevel[] = ['danger', 'warn', 'info'];

// The toolbar button carries the per-level counts, so the numbers are readable without opening it.
function renderNotifBadges(view: View, s: Store): void {
  const counts: Record<NotificationLevel, number> = { danger: 0, warn: 0, info: 0 };
  for (const n of s.notifications) counts[n.level] += 1;
  const total = s.notifications.length;
  // The badge takes the colour of the worst level present; the breakdown stays in the title.
  const worst = LEVELS.find(level => counts[level] > 0);
  view.notifBadge.className = `nb${worst ? ` ${worst}` : ''}`;
  view.notifBadge.textContent = total ? String(total) : '';
  view.notifBadge.hidden = total === 0;
  const label = `通知 ${total} 件（危険 ${counts.danger} / 警告 ${counts.warn} / 情報 ${counts.info}）`;
  view.sideBtn.title = total ? label : '通知はない';
  view.sideBtn.setAttribute('aria-label', label);
}

/** `tick 3 · 次 12s` — the countdown is redrawn every second, so the text lives in one function. */
export function loopBarText(loop: LoopInfo, now: number = Date.now()): string {
  const bits = [`tick ${loop.ticks}`];
  if (loop.nextTickAt) {
    const left = Math.ceil((Date.parse(loop.nextTickAt) - now) / 1000);
    bits.push(left > 0 ? `次 ${left}s` : 'まもなく');
  }
  if (loop.haltReason) bits.push(`理由: ${loop.haltReason}`);
  return bits.join(' · ');
}

function renderLoop(view: View, s: Store): void {
  const loop = s.loop;
  view.loopBar.hidden = !s.projectId || !loop;
  if (!s.projectId || !loop) return;
  view.loopStatus.textContent = loop.status === 'running' ? '稼働中' : loop.status === 'halted' ? '停止' : '待機';
  view.loopStatus.className = `loop-st ${loop.status}`;
  view.loopText.dataset.nextTickAt = loop.nextTickAt ?? '';
  view.loopText.textContent = loopBarText(loop);
  view.loopText.title = loop.haltReason ?? '';
  view.loopNext.hidden = loop.nextCardId === null;
  if (loop.nextCardId !== null) {
    view.loopNext.dataset.id = String(loop.nextCardId);
    view.loopNext.textContent = `次: #${loop.nextCardId}`;
  }
  view.loopStart.disabled = loop.status === 'running';
  view.loopStop.disabled = loop.status !== 'running';
  view.loopTick.disabled = loop.status !== 'running';
}

function renderNotifications(view: View, s: Store): void {
  if (view.sideNotif.hidden) { view.paneSig.notif = ''; return; }
  const sig = [
    s.projectId,
    ...s.notifications.map(n => `${n.level}:${n.kind}:${n.cardId ?? ''}:${n.title}:${n.detail}`),
  ].join('\u0001');
  if (view.paneSig.notif === sig) return;
  view.paneSig.notif = sig;
  const body = view.sideNotif;
  body.textContent = '';
  if (!s.notifications.length) {
    body.append(el('div', 'p-empty', '通知はない'));
    return;
  }
  for (const level of LEVELS) {
    const group = s.notifications.filter(n => n.level === level);
    if (!group.length) continue;
    const sec = el('section', 'p-sec');
    sec.append(el('h3', `p-h lv-${level}`, `${LEVEL_LABEL[level]} (${group.length})`));
    const list = el('div', 'p-list');
    for (const n of group) {
      const row = el('div', 'p-row');
      const main = el('div', 'p-main');
      const title = el('div', 'p-title', n.title);
      title.title = n.title;
      main.append(title);
      const sub = el('div', 'p-sub');
      sub.append(el('span', 'chip kind', n.kind));
      if (n.cardId != null) sub.append(el('span', 'cid', `#${n.cardId}`));
      if (n.detail) sub.append(el('span', 'p-note', n.detail));
      main.append(sub);
      row.append(main);
      if (n.cardId != null) {
        row.classList.add('clickable');
        row.addEventListener('click', () => view.h.onOpenCard(n.cardId as number));
      }
      list.append(row);
    }
    sec.append(list);
    body.append(sec);
  }
}

function renderOverview(view: View, s: Store): void {
  view.overview.hidden = !s.overview;
  if (!s.overview) { view.overviewSig = ''; return; }
  const sig = s.overviewRows
    .map(r => `${r.projectId}:${r.loop}:${r.counts.total}:${r.counts.blocked}:${r.counts.wipOver}:${r.columns.map(c => `${c.id}=${c.count}/${c.wipLimit ?? '-'}${c.wipOver ? '!' : ''}`).join(',')}:${(r.doingCards ?? []).map(c => `${c.id}:${c.movedAt}:${c.createdAt}:${c.title}`).join(',')}`)
    .join('|');
  if (view.overviewSig === sig) return;
  view.overviewSig = sig;
  view.overview.textContent = '';

  const head = el('div', 'ov-h');
  head.append(el('h2', undefined, '総合管理'), el('span', 'ov-n', `${s.overviewRows.length} プロジェクト`));
  view.overview.append(head);
  if (!s.overviewRows.length) {
    view.overview.append(el('div', 'empty', 'プロジェクトが無い'));
    return;
  }
  const rows = el('div', 'ov-rows');
  for (const row of s.overviewRows) {
    const slug = s.projects.find(p => p.projectId === row.projectId)?.slug ?? row.projectId;
    const b = el('button', 'ov-row');
    b.type = 'button';
    b.title = `${row.name} のボードを開く`;
    const lead = el('div', 'ov-lead');
    lead.append(el('div', 'ov-name', row.name));
    const now = Date.now();
    const stale = (row.doingCards ?? [])
      .map(c => ({ c, days: staleDays(c, now) }))
      .filter(x => x.days >= 2);
    if (stale.length) {
      const box = el('div', 'ov-stales');
      for (const { c, days } of stale) {
        const chip = el('span', 'chip warn ov-stale', `停滞 ${days}d`);
        chip.title = `#${c.id} ${c.title} が${days}日動いていない`;
        box.append(chip);
      }
      lead.append(box);
    }
    b.append(lead);
    if (row.loop !== 'idle') {
      const live = el('span', 'ov-loop', row.loop === 'running' ? '自走中' : '停止');
      live.classList.add(row.loop === 'running' ? 'on' : 'halt');
      b.append(live);
    }

    const cols = el('div', 'ov-cols');
    for (const c of row.columns) {
      const chip = el('span', 'ov-col');
      chip.append(el('span', 'ov-col-n', c.name));
      chip.append(el('span', 'ov-col-c', String(c.count)));
      chip.title = c.wipLimit !== null ? `セッションごとに最大 ${c.wipLimit} 件` : '';
      if (c.wipOver) chip.classList.add('over');
      if (c.kind === 'done') chip.classList.add('done');
      cols.append(chip);
    }
    b.append(cols);

    const counts = el('div', 'ov-counts');
    const stats: { label: string; value: number; hot: boolean }[] = [
      { label: '全体', value: row.counts.total, hot: false },
      { label: '未完了', value: row.counts.open, hot: false },
      { label: '着手可', value: row.counts.ready, hot: false },
      { label: 'ブロック', value: row.counts.blocked, hot: row.counts.blocked > 0 },
      { label: '期限切れ', value: row.counts.overdue, hot: row.counts.overdue > 0 },
      { label: 'WIP超', value: row.counts.wipOver, hot: row.counts.wipOver > 0 },
    ];
    for (const st of stats) {
      const cell = el('span', 'ov-c');
      cell.append(el('span', 'ov-c-n', st.label), el('span', 'ov-c-v', String(st.value)));
      if (st.hot) cell.classList.add('hot');
      counts.append(cell);
    }
    b.append(counts);

    b.addEventListener('click', () => view.h.onProject(slug));
    rows.append(b);
  }
  view.overview.append(rows);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, cls?: string): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (cls) node.setAttribute('class', cls);
  return node;
}

/** ノード名を 2 行に割る: 幅 190px の箱から #id の 48px を引いた残りが 1 行 13 字。 */
function wrapNodeTitle(title: string): string[] {
  if (title.length <= 13) return [title];
  const rest = title.slice(13);
  return [title.slice(0, 13), rest.length > 12 ? rest.slice(0, 12) + '…' : rest];
}

function renderGraph(view: View, s: Store): void {
  const on = s.graph && !s.overview && Boolean(s.projectId);
  view.graph.hidden = !on;
  if (!on) { view.graphSig = ''; return; }
  const layout: GraphLayout | null = s.graphLayout;
  const sig = layout
    ? `${s.projectId}|${layout.layers}|${layout.nodes.map(n => `${n.id}:${n.layer}:${n.closed}:${n.blocked}`).join(',')}|${layout.edges.map(e => `${e.from}>${e.to}`).join(',')}`
    : `none:${s.projectId}`;
  if (view.graphSig === sig) return;
  view.graphSig = sig;
  view.graph.textContent = '';

  const head = el('div', 'ov-h');
  head.append(el('h2', undefined, '依存マップ'), el('span', 'ov-n', layout ? `${layout.nodes.length} ノード / ${layout.edges.length} 依存` : ''));
  view.graph.append(head);
  if (!layout) { view.graph.append(el('div', 'empty', '読み込み中…')); return; }
  if (!layout.nodes.length) { view.graph.append(el('div', 'empty', 'カードが無い')); return; }

  const NW = 190, NH = 34, GX = 70, GY = 46, PAD = 18;
  const byLayer = new Map<number, GraphNode[]>();
  for (const n of layout.nodes) {
    const list = byLayer.get(n.layer) ?? [];
    list.push(n);
    byLayer.set(n.layer, list);
  }
  const layers = Math.max(1, layout.layers, ...[...byLayer.keys()].map(k => k + 1));
  const deepest = Math.max(...[...byLayer.values()].map(v => v.length));
  const pos = new Map<number, { x: number; y: number }>();
  for (const [layer, list] of byLayer) {
    list.sort((a, b) => a.id - b.id);
    list.forEach((n, i) => pos.set(n.id, { x: PAD + layer * (NW + GX), y: PAD + i * (NH + GY) }));
  }

  const width = PAD * 2 + layers * NW + (layers - 1) * GX;
  const height = PAD * 2 + deepest * NH + Math.max(0, deepest - 1) * GY;
  const svg = svgEl('svg', 'gsvg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '依存マップ。ノードを押すとカードが開く');

  // One arrowhead reused by every edge: direction is the point of a dependency map.
  const defs = svgEl('defs');
  const marker = svgEl('marker');
  marker.setAttribute('id', 'garrow');
  marker.setAttribute('viewBox', '0 0 10 10');
  marker.setAttribute('refX', '9');
  marker.setAttribute('refY', '5');
  marker.setAttribute('markerWidth', '7');
  marker.setAttribute('markerHeight', '7');
  marker.setAttribute('orient', 'auto');
  const tip = svgEl('path');
  tip.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
  tip.setAttribute('class', 'garrow');
  marker.append(tip);
  defs.append(marker);
  svg.append(defs);

  for (const e of layout.edges) {
    const from = pos.get(e.from);
    const to = pos.get(e.to);
    if (!from || !to) continue;
    const x1 = from.x + NW, y1 = from.y + NH / 2;
    const x2 = to.x, y2 = to.y + NH / 2;
    const path = svgEl('path', 'gedge');
    const bend = Math.max(24, (x2 - x1) / 2);
    path.setAttribute('d', `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`);
    path.setAttribute('marker-end', 'url(#garrow)');
    const title = svgEl('title');
    title.textContent = `#${e.from} → #${e.to}`;
    path.append(title);
    svg.append(path);
  }

  for (const n of layout.nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    const g = svgEl('g', 'gnode');
    if (n.closed) g.classList.add('closed');
    if (n.blocked) g.classList.add('blocked');
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    const rect = svgEl('rect');
    rect.setAttribute('x', String(p.x));
    rect.setAttribute('y', String(p.y));
    rect.setAttribute('width', String(NW));
    rect.setAttribute('height', String(NH));
    rect.setAttribute('rx', '8');
    const idText = svgEl('text');
    idText.setAttribute('x', String(p.x + 10));
    idText.setAttribute('y', String(p.y + NH / 2 + 4));
    idText.setAttribute('class', 'gid');
    idText.textContent = `#${n.id}`;
    // 2 行に折り返す: 1 行 13 字の省略では、どのノードか読めない（#60）。全文は title に残す。
    // タイトルは rect の後ろに append しないと四角で塗り潰される（SVG は描画順がそのまま重なり順）。
    const lines = wrapNodeTitle(n.title);
    const titleEls: SVGTextElement[] = [];
    for (const [i, line] of lines.entries()) {
      const t = svgEl('text');
      t.setAttribute('x', String(p.x + 48));
      t.setAttribute('y', String(p.y + NH / 2 + (lines.length > 1 ? (i === 0 ? -1 : 11) : 4)));
      t.setAttribute('class', 'gtitle');
      t.textContent = line;
      titleEls.push(t);
    }
    const tip = svgEl('title');
    tip.textContent = `#${n.id} ${n.title}`;
    g.append(rect, idText, ...titleEls, tip);
    g.addEventListener('click', () => view.h.onOpenCard(n.id));
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); view.h.onOpenCard(n.id); }
    });
    svg.append(g);
  }

  const scroll = el('div', 'gscroll');
  scroll.append(svg);
  view.graph.append(scroll);
  view.graph.append(el('div', 'ov-n', '矢印の先＝ブロックされるカード（手前が終われば着手可）。線はブロック依存だけで、関連は描かない。閉じたカードは淡く、ブロック中は枠線付き'));
}

function renderLocks(view: View, s: Store): void {
  const locks = s.projectId ? s.locks : [];
  view.locks.hidden = locks.length === 0;
  if (!locks.length) { view.locksSig = ''; return; }
  const sig = locks.map(l => `${l.resource}:${l.owner}:${l.expiresAt}`).join('\u0001');
  if (view.locksSig === sig) return;
  view.locksSig = sig;
  view.locksText.textContent = locks
    .map(l => `板${s.projectName ? `「${s.projectName}」` : ''}を ${l.owner} が保持${l.expiresAt ? `（〜${l.expiresAt.slice(5, 16).replace('T', ' ')}）` : ''}`)
    .join(' · ');
}

/**
 * The "N 件選択" bar above the board. It counts only cards the board still has (a poll can drop
 * one) but never prunes the Set: render must not write store state the poll is diffing against.
 */
function renderSelectionBar(view: View, s: Store): void {
  const bar = view.selbar;
  // One insert, ever: the bar belongs to the board's parent, right before the board.
  if (!bar.isConnected) view.board.parentNode?.insertBefore(bar, view.board);
  const keys = [...s.selection].filter(k => s.cards[k]);
  // An open pane shares the bar's corner and paints over it (same z-index, later in the DOM). A
  // bar under a pane cannot be pressed, so it steps aside; the selection survives.
  const off = keys.length === 0 || !s.projectId || view.board.hidden
    || s.focus || s.overview || s.graph || s.gantt || s.deliv || s.pane !== 'none';
  bar.hidden = off;
  bar.textContent = '';
  if (off) return;

  const h = view.h;
  bar.append(el('span', 'n', `${keys.length} 件選択`));
  for (const id of s.columnOrder) {
    const col = s.columns[id];
    const move = keys.filter(k => s.cards[k].columnId !== id);
    const b = el('button', undefined, `→ ${col.name}`);
    b.type = 'button';
    // Nobody has anywhere to go: every card in the selection is already here.
    b.disabled = move.length === 0;
    b.addEventListener('click', () => {
      for (const k of move) h.onMove(k, id);
      h.onSelect([]);
    });
    bar.append(b);
  }
  const del = el('button', 'danger', '削除');
  del.type = 'button';
  del.addEventListener('click', () => h.onDeleteMany(keys));
  const clear = el('button', undefined, '解除');
  clear.type = 'button';
  clear.addEventListener('click', () => h.onSelect([]));
  bar.append(del, clear);
}

export function renderView(view: View, s: Store): void {
  // A number being typed must survive the poll that lands mid-keystroke.
  if (document.activeElement !== view.stale) view.stale.value = String(s.staleDays);
  const projectSig = `${s.projects.map(p => `${p.slug}:${p.name}`).join('|')}#${s.projectId ?? ''}`;
  if (view.projectSig !== projectSig) {
    view.projectSig = projectSig;
    view.select.textContent = '';
    if (!s.projects.length) {
      const o = el('option', undefined, '(なし)');
      o.value = '';
      view.select.append(o);
    }
    for (const p of s.projects) {
      const o = el('option', undefined, p.name || p.slug);
      o.value = p.slug;
      view.select.append(o);
    }
    view.select.value = s.projectId ?? '';
  }

  view.focusBtn.classList.toggle('on', s.focus);
  view.focusBtn.setAttribute('aria-pressed', String(s.focus));
  // 成果物タブは板と同じ排他面。帯も Review Board もタブの中でだけ生きる（板の下には出さない）。
  const delivOn = s.deliv && !s.overview && !s.graph && !s.gantt && Boolean(s.projectId);
  view.deliv.hidden = !delivOn;
  if (delivOn) renderReview(view, s);
  else view.delivSig = '';

  view.status.textContent = [
    `build ${s.buildHash ?? '–'}`,
    s.version ? `v${s.version}` : null,
    `project ${s.projectId ?? '–'}`,
    s.generation ? `gen ${s.generation.slice(0, 12)}` : null,
    s.loading ? '…' : null,
  ].filter(Boolean).join(' · ');
  view.spin.hidden = !s.loading;

  view.errBar.hidden = !s.error;
  if (s.error) view.errBar.textContent = s.error;

  // Columns: created once per id, then diffed into order.
  const colEls: HTMLElement[] = [];
  for (const id of s.columnOrder) {
    let cv = view.cols.get(id);
    if (!cv) { cv = makeColumn(id, view.h); view.cols.set(id, cv); }
    const col = s.columns[id];
    cv.name.textContent = col.name;
    cv.el.dataset.wip = col.wipLimit === null ? '' : String(col.wipLimit);
    const n = cardsInColumn(s, id).length;
    const buckets = new Map<string, number>();
    for (const c of cardsInColumn(s, id)) {
      const key = c.sessionId ?? '';
      buckets.set(key, (buckets.get(key) ?? 0) + 1);
    }
    const maxBucket = n === 0 ? 0 : Math.max(...buckets.values());
    cv.count.textContent = String(n);
    const over = col.wipLimit !== null && maxBucket > col.wipLimit;
    cv.el.classList.toggle('over-wip', over);
    cv.count.title = col.wipLimit !== null
      ? `セッションごとに最大 ${col.wipLimit} 件${over ? ' (超過)' : ''}`
      : '';
    colEls.push(cv.el);
  }
  const staleCols: string[] = [];
  for (const id of view.cols.keys()) if (!s.columnOrder.includes(id)) staleCols.push(id);
  for (const id of staleCols) {
    view.cols.get(id)?.el.remove();
    view.cols.delete(id);
  }
  keyedDiff(view.board, colEls);

  // Cards: per column, keyed by composite id. view.cards is a node cache: an entry outlives its
  // column (folded or searched away) and comes back on the next render, listeners intact.
  for (const id of s.columnOrder) {
    const cv = view.cols.get(id);
    if (!cv) continue;
    const els: HTMLElement[] = [];
    // A saved view with focus narrows the board; the column counts still show the whole truth.
    const visible = cardsInColumn(s, id)
      .filter(card => !(s.qFocus && s.q.trim() && !cardMatches(card, s.q)));
    // The done column folds to its newest few: a long done list is what makes the board scroll.
    // "done" is a column kind, not an id; a project may name its own.
    const foldable = isDoneColumn(s, id);
    const shown = foldable && !s.doneOpen ? visible.slice(0, DONE_PREVIEW) : visible;
    for (const card of shown) {
      const key = cardKey(card.projectId, card.id);
      let node = view.cards.get(key);
      if (!node) { node = makeCardNode(key, view.h); view.cards.set(key, node); }
      updateCard(node, card, s, view.h);
      node.classList.toggle('msel', s.selection.has(key));
      // Assigned, not added: the node cache reuses the element across renders.
      node.oncontextmenu = (ev) => {
        ev.preventDefault();
        openCardMenu(view, s, key, ev.clientX, ev.clientY);
      };
      els.push(node);
    }
    keyedDiff(cv.list, els);
    cv.more.hidden = !foldable || visible.length <= DONE_PREVIEW;
    cv.more.textContent = s.doneOpen ? '畳む' : `残り ${visible.length - DONE_PREVIEW} 件を表示`;
    cv.more.setAttribute('aria-pressed', String(s.doneOpen));
  }
  const isEmpty = !s.projectId || s.columnOrder.length === 0;
  view.empty.hidden = !isEmpty;
  if (isEmpty) {
    view.empty.textContent = emptyText(s);
    view.board.hidden = true;
    view.focus.hidden = true;
  } else {
    view.board.hidden = s.focus || delivOn;
  }
  renderNotifBadges(view, s);
  renderLoop(view, s);
  renderLocks(view, s);
  renderSearch(view, s);
  renderOverview(view, s);
  renderGraph(view, s);

  // A3: the time view owns its own DOM diff (see renderGantt) — it is rebuilt only when the
  // bars, the axis or the scale actually change, so the 5s poll never steals focus.
  const ganttOn = s.gantt && !s.overview && !s.graph && Boolean(s.projectId);
  view.gantt.hidden = !ganttOn;
  if (ganttOn) {
    renderGantt(view.gantt, Object.values(s.cards), {
      projectId: s.projectId as string, scale: s.ganttScale, now: Date.now(), columns: s.columns,
      onScale: scale => view.h.onGanttScale(scale),
      onOpen: card => view.h.onOpen(cardKey(card.projectId, card.id)),
    });
  }
  view.side.hidden = s.pane === 'none' || !s.projectId;
  view.sideNotif.hidden = s.pane !== 'notifications';
  view.sideEvents.hidden = s.pane !== 'events';
  renderEvents(view, s);
  renderNotifications(view, s);
  renderFocus(view, s);
  if (s.focus || s.graph || s.overview || s.gantt || s.deliv) view.board.hidden = true;
  if (s.graph || s.overview || s.gantt || s.deliv) view.focus.hidden = true;
  renderSelectionBar(view, s);
  const toggle = (b: HTMLButtonElement, on: boolean): void => {
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  };
  toggle(view.overviewBtn, s.overview);
  toggle(view.boardBtn, !s.overview && !s.graph && !s.gantt && !s.deliv && !s.focus);
  toggle(view.graphBtn, s.graph && !s.overview);
  toggle(view.ganttBtn, s.gantt && !s.overview && !s.graph);
  toggle(view.delivBtn, delivOn);
  toggle(view.searchAllBtn, s.searchAll);
  toggle(view.sideBtn, s.pane !== 'none');
  toggle(view.sideTabNotif, s.pane === 'notifications');
  toggle(view.sideTabEvents, s.pane === 'events');
  if (view.q.value !== s.q) view.q.value = s.q;
}
