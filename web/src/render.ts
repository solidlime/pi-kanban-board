// Keyed DOM rendering: nodes are created once per key and only moved/updated afterwards.
// The v1 regression this prevents: a full innerHTML wipe on every poll, which threw away focus,
// scroll position, and let stale nodes survive with the previous board's data.
import type {
  Attachment, Card, ColumnDef, Deliverable, GraphLayout, GraphNode, NotificationLevel, SearchHit,
} from '../../src/shared/dto.js';
import { attachmentSrc, deliverableFileSrc, type LoopInfo } from './api.js';
import { attachmentItems, deliverableItems, sharedViewer } from './viewer.js';
import {
  acceptanceProgress, blocksCards, cardKey, cardMatches, cardsInColumn, clampDelivW, clampDelivH, daysSinceMoved, isBlocked, isClosed,
  isDoneColumn, isStalled, lastActorOf, openBlockers, panelDeliverables, readyCards, DONE_PREVIEW, type CardKey, type Store,
} from './store.js';
import { renderGantt, type GanttScale } from './gantt.js';

/** レビューの判定ラベル。3つは排他で、同じカードに2つ付いたら判定にならない。 */
export type Verdict = 'pass' | 'retake' | 'hold';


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
  onAddDeliverable(title: string): Promise<boolean>;
  /** 成果物パネルの並びを新↔旧で反転する（保存も呼び出し側で行う）。 */
  onToggleDelSort(): void;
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
  onTogglePane(pane: 'notifications'): void;
  onToggleOverview(): void;
  onToggleGraph(): void;
  /** Narrow the board to cards matching the search box (saved views with focus). */
  onToggleFocusQuery(on: boolean): void;
  /** Resolves the server's complaint (already formatted) or null when the patch was accepted. */
  onEditColumn(columnId: string, patch: { name?: string; wipLimit?: number | null }): Promise<string | null>;
  onLoop(action: 'start' | 'stop' | 'tick'): void;
  /** 成果物タブ（Review Board）。板・全体・依存マップ・時間と同じく排他の表示面。 */
  onToggleDeliv(): void;
  /** 左列のラベル絞込。保存は呼び出し側（saveUi）。 */
  onDelivFilter(text: string): void;
  /** 判定を1つだけ残す。null は3つとも外す。 */
  onVerdict(key: CardKey, label: Verdict | null): void;
  /** コメント = カードの body。値が変わった時だけ呼ばれる。 */
  onComment(key: CardKey, body: string): void;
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
  /** "fetch in flight" tell in the header; the status line itself lives in the tools row. */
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
  band: HTMLElement;
  bandCount: HTMLElement;
  bandSort: HTMLButtonElement;
  bandBody: HTMLElement;
  bandSig: string;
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
  notifBtn: HTMLButtonElement;
  /** One rolled-up count: three badges in a row read as three unrelated numbers. */
  notifBadge: HTMLElement;
  overviewBtn: HTMLButtonElement;
  graphBtn: HTMLButtonElement;
  ganttBtn: HTMLButtonElement;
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
  delivCount: HTMLElement;
  delivCards: HTMLElement;
  delivTable: HTMLTableElement;
  delivBody: HTMLElement;
  delivEvents: HTMLElement;
  delivSig: string;
  locks: HTMLElement;
  locksText: HTMLElement;
  locksSig: string;
  paneNotif: HTMLElement;
  paneSig: { notif: string };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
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
  const newBtn = el('button', undefined, '作成');
  newBtn.type = 'submit';
  newForm.append(newName, newBtn);
  newForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const name = newName.value.trim();
    if (!name) return;
    void h.onCreateProject(name).then(ok => { if (ok) newName.value = ''; });
  });

  const focusBtn = el('button', 'toggle', 'フォーカス');
  focusBtn.type = 'button';
  focusBtn.title = 'いま着手できるカードだけを表示';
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
  q.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); h.onCloseSearch(); q.blur(); } });
  const qres = el('div', 'qres');
  qres.hidden = true;
  qres.setAttribute('role', 'listbox');
  // 全板: the box sends no project, the server answers for every board and each hit carries its own.
  const searchAllBtn = el('button', 'toggle searchall', '全板');
  searchAllBtn.type = 'button';
  searchAllBtn.title = '全プロジェクトをまとめて検索';
  searchAllBtn.addEventListener('click', () => h.onToggleSearchAll());
  searchWrap.append(q, searchAllBtn, qres);

  // ---- view switches
  const overviewBtn = el('button', 'toggle', '全体');
  overviewBtn.type = 'button';
  overviewBtn.title = '全プロジェクトを一画面で（総合管理）';
  overviewBtn.addEventListener('click', () => h.onToggleOverview());
  const graphBtn = el('button', 'toggle', '依存マップ');
  graphBtn.type = 'button';
  graphBtn.title = '依存関係をレイヤで表示';
  graphBtn.addEventListener('click', () => h.onToggleGraph());
  const ganttBtn = el('button', 'toggle', '時間');
  ganttBtn.type = 'button';
  ganttBtn.title = 'due・移動・完了から時間の棒を出す（読み取り専用）';
  ganttBtn.addEventListener('click', () => h.onToggleGantt());
  const delivBtn = el('button', 'toggle', '成果物');
  delivBtn.type = 'button';
  delivBtn.title = '成果物の帯と Review Board（成果物・判定・コメント・イベント）';
  delivBtn.addEventListener('click', () => h.onToggleDeliv());

  // ---- notifications: per-level counts on the button itself
  const notifBtn = el('button', 'toggle notif', '通知');
  notifBtn.type = 'button';
  notifBtn.title = '警告・通知を開く';
  const notifBadge = el('span', 'nb');
  notifBtn.append(notifBadge);
  notifBtn.addEventListener('click', () => h.onTogglePane('notifications'));

  const status = el('div', 'status');
  // The status line moved into the tools drawer, so a slow fetch needs its own tell up here.
  const spin = el('span', 'spin', '…');
  spin.hidden = true;
  // Theme and density live on <html> as attributes, not in the store: they are presentation only,
  // so a change must not go through a render pass. The keys are v1's on purpose — the two
  // dashboards share an origin, and someone who picks light in one means it in the other.
  const themeBtn = el('button', 'toggle theme');
  const densityBtn = el('button', 'toggle density');
  themeBtn.type = 'button';
  themeBtn.title = 'ライト/ダークを切り替え（記憶する）';
  densityBtn.type = 'button';
  densityBtn.title = 'カードの詰まりを切り替え（記憶する）';
  const applyTheme = (light: boolean): void => {
    document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
    themeBtn.textContent = light ? 'テーマ: 明' : 'テーマ: 暗';
  };
  const applyDensity = (compact: boolean): void => {
    document.documentElement.setAttribute('data-density', compact ? 'compact' : 'normal');
    densityBtn.textContent = compact ? '密度: コンパクト' : '密度: 標準';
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
    overviewBtn, graphBtn, ganttBtn, delivBtn, sep(), status);

  // Theme and density are presentation, not project scope: they sit in the first row.
  top.append(brand, pick, searchWrap, el('div', 'grow'), spin, notifBtn, themeBtn, densityBtn, tools);

  // The drawers are parked below the header by --top-h. The header wraps, so its height is
  // observed instead of measured once per render pass.
  const parkPanels = (): void => { root.style.setProperty('--top-h', `${top.offsetHeight}px`); };
  parkPanels();
  new ResizeObserver(parkPanels).observe(top);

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

  // 成果物 lives in a strip pinned to the bottom edge: the one place always visible and never
  // over a column. It is the last surface in root, so a static (mobile) band flows below every
  // view instead of landing between two of them.
  const band = el('section', 'band');
  band.id = 'deliverables';
  band.hidden = true;
  const bandHead = el('div', 'band-h');
  const bandBody = el('div', 'panel-body');
  // Built once: the count and the sort label change on every poll, and rebuilding this row would
  // wipe whatever is half-typed in the add box.
  const bandCount = el('span');
  const bandSort = el('button', 'ic del-sort');
  bandSort.type = 'button';
  bandSort.addEventListener('click', () => h.onToggleDelSort());
  // 列幅のグリップ: 幅の真実は --deliv-w の 1 本だけ。ドラッグもキーも setDelivW を通る。
  const bandGrip = el('button', 'ic del-grip', '↔');
  bandGrip.type = 'button';
  bandGrip.title = 'ドラッグで幅を変える（←→キーでも）';
  bandGrip.setAttribute('aria-label', '成果物の列幅を変える');
  // <html> に置く: app.ts の復元と、保存側の読み取りが同じ要素を見る。
  const delivWidth = () => clampDelivW(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--deliv-w')));
  const setDelivW = (w: number) => { document.documentElement.style.setProperty('--deliv-w', clampDelivW(w) + 'px'); };
  let dragFrom = 0;
  let dragX = 0;
  bandGrip.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    dragFrom = delivWidth();
    dragX = ev.clientX;
    bandGrip.setPointerCapture(ev.pointerId);
    document.body.classList.add('resizing');
  });
  bandGrip.addEventListener('pointermove', (ev) => {
    // 幅を書くだけで保存はしない: 毎 move に localStorage を書くとドラッグが重くなる。
    if (bandGrip.hasPointerCapture(ev.pointerId)) setDelivW(dragFrom + ev.clientX - dragX);
  });
  const endDrag = (ev: PointerEvent) => {
    bandGrip.releasePointerCapture(ev.pointerId);
    document.body.classList.remove('resizing');
    h.onDelivWidth();
  };
  bandGrip.addEventListener('pointerup', (ev) => {
    if (!bandGrip.hasPointerCapture(ev.pointerId)) return;
    setDelivW(dragFrom + ev.clientX - dragX);
    endDrag(ev);
  });
  bandGrip.addEventListener('pointercancel', (ev) => {
    if (bandGrip.hasPointerCapture(ev.pointerId)) endDrag(ev);
  });
  // フォーカス中の ←→ で 16px ずつ。keys.ts は defaultPrevented を見て降りるので衝突しない。
  bandGrip.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    setDelivW(delivWidth() + (ev.key === 'ArrowRight' ? 16 : -16));
    h.onDelivWidth();
  });
  // 帯の高さ: 真実は --deliv-h の 1 本だけ。境目のグリップのドラッグと ↑↓ がここを通る。
  // .band の中に置くのは、帯が最後の表面で板が DOM 上ずっと前にあるため — 独立要素にすると
  // 位置合わせを毎フレームやり直すことになる。
  const bandResize = el('button', 'band-resize');
  bandResize.type = 'button';
  bandResize.title = 'ドラッグで高さを変える（↑↓キーでも）';
  bandResize.setAttribute('aria-label', '成果物の帯の高さを変える');
  const setDelivH = (h: number) => {
    const px = clampDelivH(h);
    if (px === undefined) return;
    document.documentElement.style.setProperty('--deliv-h', px + 'px');
  };
  let heightFrom = 0;
  let heightY = 0;
  bandResize.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    // 未設定の帯は内容ぶんの高さなので、今の実高さを開始値にする（ここで固定高さに切り替わる）。
    heightFrom = band.offsetHeight;
    heightY = ev.clientY;
    bandResize.setPointerCapture(ev.pointerId);
    document.body.classList.add('resizing-v');
  });
  bandResize.addEventListener('pointermove', (ev) => {
    // 高さを書くだけで保存はしない: 毎 move に localStorage を書くとドラッグが重くなる。
    if (bandResize.hasPointerCapture(ev.pointerId)) setDelivH(heightFrom + heightY - ev.clientY);
  });
  const endHeightDrag = (ev: PointerEvent) => {
    bandResize.releasePointerCapture(ev.pointerId);
    document.body.classList.remove('resizing-v');
    h.onDelivHeight();
  };
  bandResize.addEventListener('pointerup', (ev) => {
    if (!bandResize.hasPointerCapture(ev.pointerId)) return;
    setDelivH(heightFrom + heightY - ev.clientY);
    endHeightDrag(ev);
  });
  bandResize.addEventListener('pointercancel', (ev) => {
    if (bandResize.hasPointerCapture(ev.pointerId)) endHeightDrag(ev);
  });
  // フォーカス中の ↑↓ で 16px ずつ。入力欄にフォーカスがある間はこのボタンに届かないので
  // keys.ts の isTyping() とは衝突しない（加えて keys.ts は defaultPrevented を見て降りる）。
  bandResize.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    setDelivH(band.offsetHeight + (ev.key === 'ArrowUp' ? 16 : -16));
    h.onDelivHeight();
  });
  const bandForm = el('form', 'p-add');
  const bandInput = el('input');
  bandInput.placeholder = '成果物を追加';
  bandInput.setAttribute('aria-label', 'add deliverable');
  const bandAdd = el('button', undefined, '追加');
  bandAdd.type = 'submit';
  bandForm.append(bandInput, bandAdd);
  bandForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = bandInput.value.trim();
    if (!title) return;
    void h.onAddDeliverable(title).then(ok => { if (ok) bandInput.value = ''; });
  });
  bandHead.append(bandCount, bandSort, bandGrip, el('div', 'grow'), bandForm);
  band.append(bandHead, bandBody, bandResize);

  // ---- 成果物タブ: 帯（成果物ストリップ）＋ Review Board。板の代わりに全面を使う。
  // 帯はタブの一番上: 成果物を見てから判定する順に読める。板の下にはもう出さない。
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

  // 中央: 1 行 = 1 カード。見出しは sticky なので、長い列でも何の列か見失わない。
  const delivTable = el('table', 'rv-table');
  const rvThead = el('thead');
  const rvHrow = el('tr');
  for (const label of ['成果物', '対象', '工程', '判定', 'コメント', '更新']) rvHrow.append(el('th', undefined, label));
  rvThead.append(rvHrow);
  const delivBody = el('tbody');
  delivTable.append(rvThead, delivBody);
  const rvMain = el('section', 'rv-main');
  rvMain.append(delivTable);

  const rvEvents = el('section', 'rv-events');
  const rvEventsHead = el('div', 'rv-h');
  rvEventsHead.append(el('h2', undefined, 'イベント'));
  const delivEvents = el('div', 'rv-ev');
  rvEvents.append(rvEventsHead, delivEvents);

  review.append(rvSide, rvMain, rvEvents);
  deliv.append(band, review);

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

  // ---- right-hand panes (same look as the deliverables panel, one at a time)
  const mkPane = (title: string, onClose: () => void) => {
    const aside = el('aside', 'panel pane');
    aside.hidden = true;
    const head = el('div', 'panel-h');
    const close = el('button', 'ic', '×');
    close.type = 'button';
    close.title = '閉じる';
    close.addEventListener('click', onClose);
    head.append(el('h2', undefined, title), close);
    const body = el('div', 'panel-body');
    aside.append(head, body);
    return { aside, body };
  };
  const notifPane = mkPane('通知', () => h.onTogglePane('notifications'));

  root.append(top, errBar, loopBar, locksBar, empty, board, overview, graph, gantt, focus,
    notifPane.aside, deliv, toast);
  return {
    root, top, h, select, newName, status, spin, errBar, empty, board, selbar,
    focus, focusCount, focusList, focusEmpty, focusBtn, stale, toast, toastMsg, toastUndo,
    band, bandCount, bandSort, bandBody, bandSig: '',
    deliv, delivBtn, delivFilter, delivCount, delivCards, delivTable, delivBody, delivEvents, delivSig: '',
    q, qres, searchAllBtn, notifBtn, notifBadge, overviewBtn, graphBtn, ganttBtn,
    loopBar, loopStatus, loopText, loopNext, loopStart, loopStop, loopTick,
    overview, overviewSig: '', graph, graphSig: '', gantt, locks: locksBar, locksText, locksSig: '',
    paneNotif: notifPane.aside,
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
  const moves = el('div', 'moves');
  row.append(head, title, meta, moves);
  return row;
}

function delivPanelSig(s: Store): string {
  return [
    s.projectId,
    s.delSort,
    s.q,
    ...s.deliverables.map(d => `${d.id}:${d.title}:${d.kind}:${d.cardId ?? ''}`),
  ].join('\u0001');
}

function renderDelivPanel(view: View, s: Store): void {
  const sig = delivPanelSig(s);
  if (view.bandSig === sig) return;
  view.bandSig = sig;
  const shown = panelDeliverables(s);
  const total = s.deliverables.length;
  const headText = shown.length === total ? `成果物 (${total})` : `絞込中 ${shown.length} / 全 ${total} 枚`;
  view.bandCount.textContent = headText;
  view.bandSort.textContent = s.delSort === 'old' ? '旧→新' : '新→旧';
  view.bandSort.title = s.delSort === 'old' ? '古い順（クリックで新しい順）' : '新しい順（クリックで古い順）';
  view.bandSort.setAttribute('aria-pressed', String(s.delSort === 'old'));

  view.bandBody.textContent = '';
  const list = el('div', 'p-list');
  if (!total) list.append(el('div', 'p-empty', '成果物はまだない'));
  // 絞込で0件なのと、そもそも0件なのは別のこと。同じ文言だと何をすればいいか分からない。
  else if (!shown.length) list.append(el('div', 'p-empty', '一致する成果物が無い'));
  for (const [i, d] of shown.entries()) {
    const row = el('div', 'p-row');
    const main = el('div', 'p-main');
    const t = el('div', 'p-title', d.title);
    t.title = d.title;
    main.append(t);
    // 番号が2つ並ぶ（成果物とカード）ので、自分の番号を先頭に置き、カード側は文言で区別する。
    const sub = el('div', 'p-sub');
    sub.append(el('span', 'chip cid', `#${d.id}`));
    sub.append(el('span', 'chip kind', d.kind));
    if (d.ref) sub.append(refLink(d, shown, i));
    if (d.cardId !== null && d.cardId !== undefined) {
      const link = el('button', 'link', `カード #${d.cardId}`);
      link.type = 'button';
      link.title = `カード #${d.cardId} を開く`;
      link.addEventListener('click', () => {
        const key = cardKey(s.projectId as string, d.cardId as number);
        if (s.cards[key]) view.h.onOpen(key);
        else showToast(view, `カード #${d.cardId} はもう無い`);
      });
      sub.append(link);
    }
    main.append(sub);
    const shot = refImageThumb(d, shown, i);
    if (shot) main.append(shot);
    const thumbs = thumbStrip(s.attachments.filter(a => a.deliverableId === d.id), d.projectId);
    if (thumbs) main.append(thumbs);
    const rm = el('button', 'ic', '×');
    rm.type = 'button';
    rm.title = '成果物を削除';
    rm.addEventListener('click', () => view.h.onDeleteDeliverable(d.projectId, d.id));
    row.append(main, rm);
    list.append(row);
  }
  view.bandBody.append(list);
}

// ---------------------------------------------------------------- 成果物タブ (Review Board)

const VERDICTS: { label: Verdict; text: string }[] = [
  { label: 'pass', text: '合格' },
  { label: 'retake', text: 'リテイク' },
  { label: 'hold', text: '保留' },
];
const REF_VIDEO = /[.](mp4|webm|mov|m4v|ogv)$/i;

/** 左の一覧で選んだ行。view ではなくモジュール変数: どの描画でも同じ 1 行だけが光る。 */
let rvPicked: CardKey | null = null;
/** key -> 中央の行。左のクリックで中央を探すのに、セレクタの文字列化は使わない。 */
let rvRows = new Map<CardKey, HTMLTableRowElement>();

const verdictOf = (card: Card): Verdict | null =>
  VERDICTS.find(v => (card.labels ?? []).includes(v.label))?.label ?? null;

/** 'stage:qa' -> 'qa'。レビューが持たないラベルは板の仕事なので触らない。 */
function labelValue(card: Card, prefix: string): string | null {
  const hit = (card.labels ?? []).find(l => l.startsWith(prefix));
  const value = hit ? hit.slice(prefix.length) : '';
  return value || null;
}

function renderReview(view: View, s: Store): void {
  const filter = s.delivFilter.trim().toLowerCase();
  // 空欄は review: ラベルのカードだけ。ラベル無しの全件を並べても、レビューする列は見えない。
  const cards = Object.values(s.cards)
    .filter(c => (c.labels ?? []).some(l =>
      filter ? l.toLowerCase().includes(filter) : l.toLowerCase().startsWith('review:')))
    .sort((a, b) => a.id - b.id);
  const sig = JSON.stringify([
    s.projectId, s.delivFilter, s.delSort,
    cards.map(c => [c.id, c.version]),
    s.deliverables.map(d => [d.id, d.cardId ?? '', d.kind, d.ref]),
    s.timeline.slice(-40).map(e => [e.seq ?? 0, e.kind]),
  ]);
  if (view.delivSig === sig) return;
  // 打っている最中に組み直すと入力が消える。下げるのは書きかけのコメント欄があるときだけ
  // —— セグメントのフォーカスは描き直しの理由にならない（判定のハイライトがあとに延びる）。
  const ae = document.activeElement;
  if (ae instanceof HTMLInputElement && ae.classList.contains('rv-body') && view.delivTable.contains(ae) && ae.value !== (ae.dataset.saved ?? '')) return;
  view.delivSig = sig;
  if (document.activeElement !== view.delivFilter) view.delivFilter.value = s.delivFilter;
  renderReviewCards(view, s, cards, filter);
  renderReviewTable(view, s, cards, filter);
  renderReviewEvents(view, s);
}

function renderReviewCards(view: View, s: Store, cards: Card[], filter: string): void {
  const tally: Record<Verdict, number> = { pass: 0, retake: 0, hold: 0 };
  for (const c of cards) { const v = verdictOf(c); if (v) tally[v] += 1; }
  view.delivCount.textContent = (filter ? cards.length + ' 件' : 'review: ラベル ' + cards.length + ' 件')
    + ' · 合格 ' + tally.pass + ' / リテイク ' + tally.retake + ' / 保留 ' + tally.hold;
  view.delivCards.textContent = '';
  if (!cards.length) {
    view.delivCards.append(el('div', 'rv-empty',
      filter ? '一致するカードが無い' : 'review: ラベルのカードが無い。カードに review:<名前> を付けると並ぶ'));
    return;
  }
  for (const card of cards) {
    const key = cardKey(card.projectId, card.id);
    const verdict = verdictOf(card);
    const row = el('button', 'rv-card' + (rvPicked === key ? ' picked' : ''));
    row.type = 'button';
    row.dataset.key = key;
    row.append(
      el('span', 'rv-dot ' + (verdict ?? 'none')),
      el('span', 'rv-card-t', card.title),
      el('span', 'cid', '#' + card.id),
    );
    row.title = '中央の行へスクロール';
    row.addEventListener('click', () => {
      rvPicked = key;
      for (const n of view.delivCards.querySelectorAll('.rv-card')) n.classList.toggle('picked', n === row);
      for (const tr of rvRows.values()) tr.classList.toggle('picked', tr.dataset.key === key);
      rvRows.get(key)?.scrollIntoView({ block: 'center' });
    });
    view.delivCards.append(row);
  }
}

function renderReviewTable(view: View, s: Store, cards: Card[], filter: string): void {
  view.delivBody.textContent = '';
  rvRows = new Map();
  if (!cards.length) {
    const tr = el('tr');
    const td = el('td', 'rv-empty-cell', filter ? '一致するカードが無い' : 'review: ラベルのカードが無い');
    td.colSpan = 6;
    tr.append(td);
    view.delivBody.append(tr);
    return;
  }
  for (const card of cards) {
    const key = cardKey(card.projectId, card.id);
    const tr = el('tr', rvPicked === key ? 'picked' : undefined);
    tr.dataset.key = key;
    tr.append(
      delivCell(s, card), whatCell(card), stageCell(s, card),
      verdictCell(view, card, key), bodyCell(view, card, key), updatedCell(card),
    );
    rvRows.set(key, tr);
    view.delivBody.append(tr);
  }
}

/**
 * プレビューに出す成果物。cardId の紐付けが正で、無いときだけ run: の値（無ければタイトル）を
 * ref/title に含む 1 件で代用する —— 紐付けを省いたカードでも成果物が見えるように。
 */
function previewFor(card: Card, deliverables: Deliverable[]): Deliverable[] {
  const linked = deliverables.filter(d => d.cardId === card.id);
  if (linked.length) return linked;
  const v = (labelValue(card, 'run:') ?? card.title).toLowerCase();
  const hit = v ? deliverables.find(d => d.ref.toLowerCase().includes(v) || d.title.toLowerCase().includes(v)) : undefined;
  return hit ? [hit] : [];
}

/** 成果物: 画像はサムネ、動画は metadata だけ読む <video>、それ以外は kind の札。 */
function delivCell(s: Store, card: Card): HTMLElement {
  const td = el('td', 'rv-deliv');
  const linked = previewFor(card, s.deliverables);
  if (!linked.length) { td.append(el('span', 'rv-dim', '成果物なし')); return td; }
  const items = deliverableItems(linked);
  for (const [i, d] of linked.entries()) {
    const open = el('button', 'rv-thumb');
    open.type = 'button';
    open.title = d.title;
    if (REF_IMAGE.test(d.ref)) {
      const img = el('img');
      img.loading = 'lazy';
      img.src = deliverableFileSrc(d.projectId, d.id);
      img.alt = d.title;
      open.append(img);
    } else if (REF_VIDEO.test(d.ref)) {
      const vid = el('video');
      vid.muted = true;
      vid.preload = 'metadata';
      vid.src = deliverableFileSrc(d.projectId, d.id);
      open.append(vid);
    } else {
      open.append(el('span', 'chip kind', d.kind));
    }
    open.addEventListener('click', () => theViewer().open(items, i));
    td.append(open);
  }
  return td;
}

function whatCell(card: Card): HTMLElement {
  const td = el('td', 'rv-what');
  const title = el('div', 'rv-title', card.title);
  title.title = card.title;
  td.append(title);
  const run = labelValue(card, 'run:');
  if (run) td.append(el('span', 'chip run', run));
  return td;
}

function stageCell(s: Store, card: Card): HTMLElement {
  const td = el('td');
  td.append(el('span', 'chip', labelValue(card, 'stage:') ?? s.columns[card.columnId]?.name ?? card.columnId));
  return td;
}

/** 3 つのセグメントは排他: 押すと自分だけが残り、もう一度押すと 3 つとも外れる。 */
function verdictCell(view: View, card: Card, key: CardKey): HTMLElement {
  const td = el('td', 'rv-verdict');
  const active = verdictOf(card);
  for (const v of VERDICTS) {
    const on = active === v.label;
    const b = el('button', 'rv-seg' + (on ? ' on ' + v.label : ''), v.text);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'もう一度押すと判定を外す' : v.text + ' にする';
    b.addEventListener('click', () => view.h.onVerdict(key, on ? null : v.label));
    td.append(b);
  }
  return td;
}

function bodyCell(view: View, card: Card, key: CardKey): HTMLElement {
  const td = el('td');
  const input = el('input', 'rv-body');
  input.value = card.body ?? '';
  input.placeholder = 'コメント（Enter か欄外クリックで保存）';
  input.setAttribute('aria-label', '#' + card.id + ' のコメント');
  // 送った値は element に持たせる: Enter の後に blur が続けて発火しても 2本目の PATCH は出ない（古い version で 409 になっていた）。
  // 変わっていない値を PATCH すると、要らない version を 1 つ進めて他の編集を 409 にする。
  input.dataset.saved = card.body ?? '';
  const commit = (): void => {
    if (input.value === input.dataset.saved) return;
    input.dataset.saved = input.value;
    view.h.onComment(key, input.value);
  };
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } });
  input.addEventListener('blur', commit);
  td.append(input);
  return td;
}

function updatedCell(card: Card): HTMLElement {
  const td = el('td', 'rv-upd');
  td.append(el('span', 'cid', '#' + card.id), el('span', 'rv-v', 'v' + card.version));
  return td;
}

/** SSE が届く前の「何が起きたか」: timeline のカードイベントを新しい順に、等幅で並べるだけ。 */
function renderReviewEvents(view: View, s: Store): void {
  view.delivEvents.textContent = '';
  const events = s.timeline
    .filter(e => e.entityType === 'card')
    .sort((a, b) => (a.at === b.at ? (b.seq ?? 0) - (a.seq ?? 0) : a.at < b.at ? 1 : -1))
    .slice(0, 40);
  if (!events.length) { view.delivEvents.append(el('div', 'rv-empty', 'イベントなし')); return; }
  for (const e of events) {
    const pl = (e.payload ?? {}) as { version?: number; patches?: string[]; changed?: string[] };
    const fields = pl.patches ?? pl.changed ?? [];
    const row = el('div', 'rv-ev-row');
    row.append(el('span', 'rv-ev-k', e.kind));
    // entityId は 'projectId#id'。表示に要るのは id だけなので最後の # 以降を取る。
    row.append(el('span', 'cid', '#' + e.entityId.slice(e.entityId.lastIndexOf('#') + 1)));
    if (typeof pl.version === 'number') row.append(el('span', 'rv-v', 'v' + pl.version));
    if (fields.length) row.append(el('span', 'rv-ev-f', fields.join(' ')));
    if (e.actor) row.append(el('span', 'rv-ev-a', e.actor));
    row.append(el('span', 'rv-ev-at', e.at.slice(5, 16).replace('T', ' ')));
    view.delivEvents.append(row);
  }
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
        (row.querySelector('.prio') as HTMLElement).textContent = `p${card.priority}`;
        (row.querySelector('.cid') as HTMLElement).textContent = `#${card.id}`;
        (row.querySelector('.title') as HTMLElement).textContent = card.title;
        const meta = row.querySelector('.meta') as HTMLElement;
        meta.textContent = '';
        meta.append(el('span', 'chip', s.columns[card.columnId]?.name ?? card.columnId));
        if (card.owner) meta.append(el('span', 'chip owner', `@${card.owner}`));
        if (card.due) meta.append(el('span', 'chip', `due ${card.due}`));
        const progress = acceptanceProgress(card.body);
        if (progress.total) meta.append(el('span', 'chip acc', `☑ ${progress.done}/${progress.total}`));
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

const REF_IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/** `ref` is a full path: the chip shows the file name and keeps the path in the tooltip. */
const refName = (ref: string): string => ref.split(/[\\/]/).pop() || ref;

// #16/#19: the board and the card dialog share one viewer, made on first use. The dialog lives in
// the top layer, so Esc closes it and leaves whatever was behind it open.
const theViewer = sharedViewer;

/** The chip opens the readable view in place — no new tab, no page change. */
function refLink(d: Deliverable, list: readonly Deliverable[], index: number): HTMLElement {
  const link = el('button', 'chip', refName(d.ref));
  link.type = 'button';
  link.title = d.ref;
  link.addEventListener('click', () => theViewer().open(deliverableItems(list), index));
  return link;
}

/** An image ref gets a thumbnail too; its `src` is the raw bytes, the click opens the viewer. */
function refImageThumb(d: Deliverable, list: readonly Deliverable[], index: number): HTMLElement | null {
  if (!REF_IMAGE.test(d.ref)) return null;
  const a = el('button', 'thumb-w');
  a.type = 'button';
  a.title = d.ref;
  const img = el('img', 'thumb');
  img.src = deliverableFileSrc(d.projectId, d.id);
  img.alt = refName(d.ref);
  img.loading = 'lazy';
  a.append(img);
  a.addEventListener('click', () => theViewer().open(deliverableItems(list), index));
  return a;
}

export function thumbStrip(list: Attachment[], projectId: string): HTMLElement | null {
  if (!list.length) return null;
  const items = attachmentItems(projectId, list);
  const wrap = el('div', 'thumbs');
  for (const [i, a] of list.entries()) {
    if (a.mime.startsWith('image/')) {
      const btn = el('button', 'thumb-w');
      btn.type = 'button';
      btn.title = a.name;
      const img = el('img', 'thumb');
      img.loading = 'lazy';
      img.src = attachmentSrc(projectId, a.id);
      img.alt = a.name;
      btn.append(img);
      btn.addEventListener('click', () => theViewer().open(items, i));
      wrap.append(btn);
    } else {
      // Same split as the detail strip: only images paint, everything else opens through /view.
      const doc = el('button', 'thumb doc');
      doc.type = 'button';
      doc.textContent = docLabel(a.mime);
      doc.title = a.name;
      doc.addEventListener('click', () => theViewer().open(items, i));
      wrap.append(doc);
    }
  }
  return wrap;
}

function docLabel(mime: string): string {
  if (mime === 'application/pdf') return 'PDF';
  if (mime.startsWith('video/')) return '動画';
  if (mime.startsWith('audio/')) return '音声';
  if (mime.includes('zip')) return 'ZIP';
  return '文書';
}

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
  view.notifBtn.title = total ? label : '通知はない';
  view.notifBtn.setAttribute('aria-label', label);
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

function paneBody(aside: HTMLElement): HTMLElement {
  const body = aside.querySelector('.panel-body');
  return body instanceof HTMLElement ? body : aside;
}

function renderNotifications(view: View, s: Store): void {
  if (view.paneNotif.hidden) { view.paneSig.notif = ''; return; }
  const sig = [
    s.projectId,
    ...s.notifications.map(n => `${n.level}:${n.kind}:${n.cardId ?? ''}:${n.title}:${n.detail}`),
  ].join('\u0001');
  if (view.paneSig.notif === sig) return;
  view.paneSig.notif = sig;
  const body = paneBody(view.paneNotif);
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
    .map(r => `${r.projectId}:${r.loop}:${r.counts.total}:${r.counts.blocked}:${r.counts.wipOver}:${r.columns.map(c => `${c.id}=${c.count}/${c.wipLimit ?? '-'}`).join(',')}`)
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
    b.append(el('div', 'ov-name', row.name));
    if (row.loop !== 'idle') {
      const live = el('span', 'ov-loop', row.loop === 'running' ? '自走中' : '停止');
      live.classList.add(row.loop === 'running' ? 'on' : 'halt');
      b.append(live);
    }

    const cols = el('div', 'ov-cols');
    for (const c of row.columns) {
      const chip = el('span', 'ov-col');
      chip.append(el('span', 'ov-col-n', c.name));
      const over = c.wipLimit !== null && c.count > c.wipLimit;
      chip.append(el('span', 'ov-col-c', c.wipLimit !== null ? `${c.count}/${c.wipLimit}` : String(c.count)));
      if (over) chip.classList.add('over');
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
      const cell = el('span', 'ov-c', `${st.label} ${st.value}`);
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
    const titleText = svgEl('text');
    titleText.setAttribute('x', String(p.x + 48));
    titleText.setAttribute('y', String(p.y + NH / 2 + 4));
    titleText.setAttribute('class', 'gtitle');
    const short = n.title.length > 13 ? `${n.title.slice(0, 13)}…` : n.title;
    titleText.textContent = short;
    const tip = svgEl('title');
    tip.textContent = `#${n.id} ${n.title}`;
    g.append(rect, idText, titleText, tip);
    g.addEventListener('click', () => view.h.onOpenCard(n.id));
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); view.h.onOpenCard(n.id); }
    });
    svg.append(g);
  }

  const scroll = el('div', 'gscroll');
  scroll.append(svg);
  view.graph.append(scroll);
  view.graph.append(el('div', 'ov-n', '閉じたカードは淡く、ブロック中は枠線付き'));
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
  view.band.hidden = !delivOn;
  if (delivOn) { renderDelivPanel(view, s); renderReview(view, s); }
  else { view.bandSig = ''; view.delivSig = ''; }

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
    cv.count.textContent = col.wipLimit !== null ? `${n}/${col.wipLimit}` : String(n);
    const over = col.wipLimit !== null && n > col.wipLimit;
    const at = col.wipLimit !== null && n >= col.wipLimit;
    cv.el.classList.toggle('over-wip', over);
    cv.el.classList.toggle('at-wip', at && !over);
    cv.count.title = at
      ? (over ? `WIP上限超過 (${col.wipLimit})` : `WIP満杯 (${col.wipLimit}) — これ以上入れられない`)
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
  view.paneNotif.hidden = s.pane !== 'notifications' || !s.projectId;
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
  toggle(view.graphBtn, s.graph && !s.overview);
  toggle(view.ganttBtn, s.gantt && !s.overview && !s.graph);
  toggle(view.delivBtn, delivOn);
  toggle(view.searchAllBtn, s.searchAll);
  toggle(view.notifBtn, s.pane === 'notifications');
  if (view.q.value !== s.q) view.q.value = s.q;
}
