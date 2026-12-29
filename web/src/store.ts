// Normalized board store: cards keyed by composite identity (`projectId#id`), columns by id.
// Every mutation is a plain function over one object so a render can be diffed against the last one.
import type {
  BoardSnapshot, Card, ColumnDef, Deliverable, Dependency, Project,
  Attachment, GraphLayout, LoopState, Notification, OverviewRow, SearchHit,
} from '../../src/shared/dto.js';
import type { ProjectRef } from '../../src/shared/api.js';
import type { TimelineEvent } from '../../src/shared/events.js';
import type { BoardLock, LoopInfo } from './api.js';

export type {
  BoardSnapshot, Card, ColumnDef, Deliverable, Dependency, Project, ProjectRef, TimelineEvent,
  Attachment, GraphLayout, LoopState, Notification, OverviewRow, SearchHit,
};

export type CardKey = string; // `${projectId}#${id}` — never a bare id

/** Days a DOING card may sit unmoved before it is flagged (v1's STALE); the header can change it. */
export const STALE_DAYS_DEFAULT = 7;
const DAY_MS = 86_400_000;

export function cardKey(projectId: string, id: number): CardKey { return `${projectId}#${id}`; }
export function keyOf(card: Card): CardKey { return cardKey(card.projectId, card.id); }

export function parseKey(key: CardKey): { projectId: string; id: number } {
  const i = key.lastIndexOf('#');
  return { projectId: key.slice(0, i), id: Number(key.slice(i + 1)) };
}

export interface Store {
  /** Slug of the board being shown. Null = nothing selected. */
  projectId: string | null;
  projectName: string | null;
  projects: ProjectRef[];
  columns: Record<string, ColumnDef>;
  columnOrder: string[];
  cards: Record<CardKey, Card>;
  /** Directed edges; `fromCard` blocks `toCard` when type === 'blocks'. */
  dependencies: Dependency[];
  deliverables: Deliverable[];
  timeline: TimelineEvent[];
  /** Focus mode: only "ready now" cards are shown. */
  focus: boolean;
  /** Right-hand sidebar; never two tabs at once. Persisted. */
  pane: Pane;
  /** Done column expanded past its newest few cards. Persisted: a long done list is the reason. */
  doneOpen: boolean;
  /** Days in DOING before a card is flagged as stalled; 0 turns the flag off. Persisted. */
  staleDays: number;
  /** 成果物パネルの並び: `new` = id 降順（新しいのが上）, `old` = 昇順。Persisted. */
  delSort: 'new' | 'old';
  /** 詳細表の列ソート列。空 = 列ソートなし（delSort の id 順に任せる）。Persisted. */
  delCol: DelivSortCol;
  /** 詳細表の列ソート向き。Persisted. */
  delColDir: 'asc' | 'desc';
  /** Overview (総合管理) replaces the board while true. */
  overview: boolean;
  overviewRows: OverviewRow[];
  /** Dependency map replaces the board while true. */
  graph: boolean;
  graphLayout: GraphLayout | null;
  /** Time view (gantt) replaces the board while true; the axis granularity is `ganttScale`. */
  gantt: boolean;
  ganttScale: 'week' | 'month';
  /** 成果物タブ (Review Board) replaces the board while true. Persisted via SavedView. */
  deliv: boolean;
  /** 成果物タブの左列のラベル絞込。Persisted with the other UI prefs. */
  delivFilter: string;
  /** 成果物検索: #id / タイトル / ref / 種別 / 紐付け先カード名。Persisted（判定フィルタ・並びとは直交）。 */
  delivQuery: string;
  /** 判定フィルタ: すべて / 判定済 / 未判定。Persisted（kb.v2.ui）。並びは変えず、絞るだけ。 */
  delivVerdict: DelivVerdict;
  /** アーカイブだけ表示（成果物の meta.archived）。Persisted（kb.v2.ui）。オフは除外、オンはそれだけ。 */
  delivArchiveOnly: boolean;
  /** 中列の表示: 表（1 行 = 1 カード）か、サムネのグリッドか。Persisted（kb-deliv-mode）。 */
  delivMode: DelivMode;
  /** サムネの大きさ（縮小表示の 1 辺）。Persisted（kb-deliv-thumb-size）。 */
  delivThumbSize: number;
  /** Search box text; `hits === null` means the results overlay is closed. */
  q: string;
  hits: SearchHit[] | null;
  /** Search every board instead of the current one; hits then carry their own projectId. */
  searchAll: boolean;
  /** A saved view with focus filters the board down to cards matching `q`. */
  qFocus: boolean;
  notifications: Notification[];
  attachments: Attachment[];
  /** A6: display only — who holds this board right now. Empty when the endpoint says nothing. */
  locks: BoardLock[];
  loop: LoopInfo | null;
  generation: string | null;
  buildHash: string | null;
  version: string | null;
  /** True once a snapshot for `projectId` has landed. */
  loaded: boolean;
  loading: boolean;
  /** Last failure, already formatted for the status bar. */
  error: string | null;
  /** Cards with a request in flight (render only; never persisted). */
  pending: Set<CardKey>;
  /** Cards picked by marquee or right-click; empty = none. */
  selection: Set<CardKey>;
  /**
   * Cards whose delete is waiting out the undo window. Deliberately not board-scoped and not
   * reset by resetBoard: a poll or a project switch inside the window must not resurrect one.
   */
  vanishing: Set<CardKey>;
}

export type Pane = 'none' | 'notifications' | 'events';
/** 成果物タブ中列の表示モード。Persisted（kb-deliv-mode）。 */
export type DelivMode = 'table' | 'thumb';
/** レビュー盤の判定フィルタ。並び順には入らず、出すカード / 成果物を絞るだけ。 */
export type DelivVerdict = 'all' | 'judged' | 'unjudged';
/** 詳細表の列ソート対象列。空文字は未指定（delSort の id 順）。 */
export type DelivSortCol = '' | 'title' | 'card' | 'col' | 'verdict' | 'comment' | 'updated';
/** 列ソートの有効値（保存値の検証にも使う）。 */
export const DELIV_SORT_COLS = ['title', 'card', 'col', 'verdict', 'comment', 'updated'] as const;
/** The five exclusive surfaces a reload can return to. */
export type SavedView = 'board' | 'deliv' | 'overview' | 'graph' | 'gantt';

/** The visible view, in renderView's priority order: overview > graph > gantt > deliv > board. */
export function currentView(s: Store): SavedView {
  if (s.overview) return 'overview';
  if (s.graph) return 'graph';
  if (s.gantt) return 'gantt';
  if (s.deliv) return 'deliv';
  return 'board';
}

export function createStore(): Store {
  return {
    projectId: null, projectName: null, projects: [],
    columns: {}, columnOrder: [], cards: {},
    dependencies: [], deliverables: [], timeline: [], focus: false,
    pane: 'none', overview: false, overviewRows: [], graph: false, graphLayout: null,
    doneOpen: false,
    staleDays: STALE_DAYS_DEFAULT,
    delSort: 'new',
    delCol: '', delColDir: 'asc',
    gantt: false, ganttScale: 'week', deliv: false, delivFilter: '', delivVerdict: 'all', delivQuery: '', delivArchiveOnly: false, delivMode: 'table', delivThumbSize: 180,
    q: '', hits: null, searchAll: false, qFocus: false, notifications: [], attachments: [], locks: [], loop: null,
    generation: null, buildHash: null, version: null,
    loaded: false, loading: false, error: null, pending: new Set(), selection: new Set(), vanishing: new Set(),
  };
}

export function setMeta(s: Store, meta: { buildHash?: string; version?: string }): void {
  s.buildHash = meta.buildHash ?? s.buildHash;
  s.version = meta.version ?? s.version;
}

export function setProjects(s: Store, projects: ProjectRef[]): void {
  s.projects = projects;
}

/** Drops every board-shaped field. Called on project switch so no card can leak across boards. */
export function resetBoard(s: Store, projectId: string | null): void {
  s.projectId = projectId;
  s.projectName = projectId ? s.projects.find(x => x.slug === projectId)?.name ?? null : null;
  s.columns = {};
  s.columnOrder = [];
  s.cards = {};
  s.dependencies = [];
  s.deliverables = [];
  s.timeline = [];
  // Board-scoped extras: a stale hit/attachment from another project must never be clickable.
  s.hits = null;
  s.notifications = [];
  s.attachments = [];
  s.locks = [];
  s.loop = null;
  s.graphLayout = null;
  s.graph = false;
  s.gantt = false;
  s.deliv = false;
  // Overlay panes are board-scoped too: their contents were fetched for the old project.
  s.pane = 'none';
  s.qFocus = false;
  s.generation = null;
  s.loaded = false;
  s.error = null;
  s.pending = new Set();
  // A selection of the previous board's keys would delete cards nobody can see.
  s.selection = new Set();
}

/**
 * Applies a full snapshot. Returns false (and changes nothing) when the snapshot belongs to
 * another project — a late response must never repaint the wrong board.
 */
export function applySnapshot(s: Store, projectId: string, snap: BoardSnapshot): boolean {
  if (!snap || !snap.project) return false;
  const got = snap.project.slug ?? snap.project.projectId;
  if (got !== projectId) return false;

  s.projectId = projectId;
  s.projectName = snap.project.name ?? null;
  s.generation = snap.generation ?? null;
  s.columns = {};
  for (const c of snap.columns ?? []) s.columns[c.id] = c;
  s.columnOrder = [...(snap.columns ?? [])]
    .sort((a, b) => a.ord - b.ord || a.id.localeCompare(b.id))
    .map(c => c.id);
  s.cards = {};
  for (const c of snap.cards ?? []) {
    if (!s.vanishing.has(keyOf(c))) s.cards[keyOf(c)] = c;
  }
  // Only keep edges whose endpoints exist on this board — a half-applied snapshot must not
  // make a card look blocked by an id the UI cannot name.
  s.dependencies = (snap.dependencies ?? []).filter(d => s.cards[cardKey(d.projectId, d.fromCard)] && s.cards[cardKey(d.projectId, d.toCard)]);
  s.loaded = true;
  return true;
}

/** Server-authoritative card upsert (create/patch/move responses). */
export function upsertCard(s: Store, card: Card): boolean {
  if (!card || card.projectId !== s.projectId) return false;
  if (s.vanishing.has(keyOf(card))) return false; // on its way out: a poll or a tick may hand it back
  s.cards[keyOf(card)] = card;
  return true;
}

/** Hides a card until its undo window closes; `applySnapshot`/`upsertCard` skip it too. */
export function vanishCard(s: Store, key: CardKey): void {
  s.vanishing.add(key);
  delete s.cards[key];
  // Nothing hidden stays selected: an undo brings the card back unpicked, not silently picked.
  s.selection.delete(key);
  // Drop its edges too, or `openBlockers` reads the missing `from` as "nothing blocks this"
  // and offers a card that is still blocked (the card is hidden, not gone).
  s.dependencies = s.dependencies.filter(d => cardKey(d.projectId, d.fromCard) !== key && cardKey(d.projectId, d.toCard) !== key);
}

/** Ends the window: either an undo put the card back, or the server confirmed it is gone. */
export function revealCard(s: Store, key: CardKey): void {
  s.vanishing.delete(key);
}

export function removeCard(s: Store, key: CardKey): void { delete s.cards[key]; }

/** Optimistic column change; the move response replaces the card with the server copy. */
export function applyLocalMove(s: Store, key: CardKey, columnId: string): void {
  const card = s.cards[key];
  if (card) s.cards[key] = { ...card, columnId };
}

/** Cards of one column in canonical order: priority desc, then id asc (same as core/card.ts). */
export function cardsInColumn(s: Store, columnId: string): Card[] {
  const out: Card[] = [];
  for (const c of Object.values(s.cards)) {
    if (c.columnId === columnId && c.projectId === s.projectId) out.push(c);
  }
  return out.sort((a, b) => b.priority - a.priority || a.id - b.id);
}

/**
 * 成果物パネルに並べるもの: 検索語（`s.q`）があれば title の部分一致だけ、並びは `delSort` の向き。
 * API の返す順には頼らず id で決める（並び順が変わっても同じ答えになるように）。
 */
export function panelDeliverables(s: Store): Deliverable[] {
  const q = s.q.trim().toLowerCase();
  const list = q ? s.deliverables.filter(d => d.title.toLowerCase().includes(q)) : s.deliverables;
  const dir = s.delSort === 'old' ? 1 : -1;
  return [...list].sort((a, b) => (a.id - b.id) * dir);
}

/** レビューの判定ラベル。5つは排他のはずだが、2つ付いていたら先に並ぶ方（通過 > 要修正 > 確定 > 別カード > 中止）を採る。 */
export type Verdict = 'pass' | 'retake' | 'final' | 'spin' | 'abort';

/** 表示順は 通過 → 要修正 → 確定 → 別カード → 中止。保存値はサーバー側 src/core/verdict.ts と同じ 5 つ。 */
export const VERDICTS: { label: Verdict; text: string }[] = [
  { label: 'pass', text: '通過' },
  { label: 'retake', text: '要修正' },
  { label: 'final', text: '確定' },
  { label: 'spin', text: '別カード' },
  { label: 'abort', text: '中止' },
];

/** 判定の表示状態は 5 値のどれか 1 つ。カードは labels、孤立成果物は meta.verdict から読む。 */
const verdictIn = (values: readonly string[]): Verdict | null =>
  VERDICTS.find(v => values.includes(v.label))?.label ?? null;
export const verdictOf = (card: Card): Verdict | null => verdictIn(card.labels ?? []);
/** 紐付けの無い成果物の判定: 自分の meta.verdict（null もキー無しも「判定なし」）。 */
export const deliverableVerdictOf = (d: Deliverable): Verdict | null => verdictIn([String(d.meta?.verdict ?? '')]);

/** 理由が要る判定: 要修正・中止はコメントが空のまま押せない（#104）。 */
export function needsComment(v: Verdict | null): boolean {
  return v === 'retake' || v === 'abort';
}

/** 成果物のアーカイブ判定: 明示フラグ meta.archived === true のときだけ。判定は影響しない。 */
export function isArchivedDeliverable(d: Deliverable): boolean {
  return d.meta?.archived === true;
}

/** アーカイブ表示の当否: オフは通常だけ、オンはアーカイブだけ（判定フィルタ・検索とは直交）。 */
export function archiveShown(archived: boolean, archiveOnly: boolean): boolean {
  return archived === archiveOnly;
}

/** 判定フィルタの当否: 'all' は素通し、あとは判定の有無で分かれる。 */
export function verdictShown(v: Verdict | null, pick: DelivVerdict): boolean {
  return pick === 'all' || Boolean(v) === (pick === 'judged');
}

/**
 * レビュー盤に並べるカード: 検索語が空なら review: ラベルか紐付く成果物があるカード。検索語が
 * あるときはラベルの部分一致だけ。並びは id と向きだけで決まり、判定の有無は位置に影響しない
 * （delivVerdict は絞るだけで、順序の式には入らない）。
 */
export function reviewCards(s: Store): Card[] {
  const q = s.delivFilter.trim().toLowerCase();
  const dir = s.delSort === 'old' ? 1 : -1;
  const hasDeliv = new Set(s.deliverables.map(d => d.cardId).filter((id): id is number => id != null));
  return Object.values(s.cards)
    .filter(c => q
      ? (c.labels ?? []).some(l => l.toLowerCase().includes(q))
      : (c.labels ?? []).some(l => l.toLowerCase().startsWith('review:')) || hasDeliv.has(c.id))
    .filter(c => verdictShown(verdictOf(c), s.delivVerdict))
    // 成果物なしは判定対象がない: 未判定フィルタに出さない（すべて・判定済は判定の有無だけで見る）。
    .filter(c => s.delivVerdict !== 'unjudged' || hasDeliv.has(c.id))
    .sort((a, b) => (a.id - b.id) * dir);
}

/**
 * 詳細表の列ソート用の比較キー。行の見た目から取り出し、sortReviewRows で並べ替える。
 * colIndex は columnOrder の位置（-1 は列なし = 孤立行）。updatedAt が空なら updatedId で比べる。
 */
export interface ReviewSortRow {
  title: string;
  cardTitle: string;
  col: string;
  colIndex: number;
  verdict: Verdict | null;
  comment: string;
  updatedAt: string;
  updatedId: number;
}

const plainTitle = (s: string): string =>
  String(s ?? '').replace(/<[^>]*>/g, '').replace(/\*\*|__|[*_`]/g, '').trim();

/** 文字列比較: 空は昇順・降順どちらでも末尾へ。日本語は numeric で数字を数値として並べる。 */
const textOrder = (a: string, b: string, dir: number): number => {
  if (!a || !b) return a === b ? 0 : a ? -1 : 1;
  return a.localeCompare(b, 'ja', { numeric: true }) * dir;
};

const verdictRank = (v: Verdict): number => VERDICTS.findIndex(x => x.label === v);

/** 詳細表の行を列で並べ替える。未指定列は元順のコピー、同値は元の順（安定）を保つ。 */
export function sortReviewRows<T extends ReviewSortRow>(
  rows: readonly T[], col: DelivSortCol, dir: 'asc' | 'desc',
): T[] {
  if (!col) return [...rows];
  const sign = dir === 'desc' ? -1 : 1;
  const cmp = (a: T, b: T): number => {
    switch (col) {
      case 'title': return textOrder(plainTitle(a.title), plainTitle(b.title), sign);
      case 'card': return textOrder(a.cardTitle, b.cardTitle, sign);
      case 'col': {
        const am = a.colIndex < 0, bm = b.colIndex < 0;
        if (am || bm) return am === bm ? 0 : am ? 1 : -1;
        return (a.colIndex - b.colIndex) * sign;
      }
      case 'verdict': {
        if (a.verdict === null || b.verdict === null) return a.verdict === b.verdict ? 0 : a.verdict === null ? 1 : -1;
        return (verdictRank(a.verdict) - verdictRank(b.verdict)) * sign;
      }
      case 'comment': return textOrder(a.comment, b.comment, sign);
      case 'updated': {
        if (a.updatedAt && b.updatedAt) {
          const byTs = a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0;
          return byTs * sign;
        }
        if (a.updatedAt || b.updatedAt) return a.updatedAt ? -1 : 1;
        return (a.updatedId - b.updatedId) * sign;
      }
      default: return 0;
    }
  };
  return rows.map((row, i) => ({ row, i }))
    .sort((a, b) => cmp(a.row, b.row) || a.i - b.i)
    .map(x => x.row);
}

/**
 * 成果物検索の当たり判定。q は trim + lowercase してから比べる。空なら常に true なので、
 * 呼び出し側は「絞っているか」を分岐しなくてよい。#id はその番号にだけ当たり（厳密一致）、
 * 数字だけのクエリは番号の部分一致。成果物自身は番号・タイトル・ref（フルパスと basename）・
 * 種別、紐付け先カードはタイトル、コメントと判定（コード・表示語）が対象。
 */
export function delivMatches(d: Deliverable, cardTitle: string | null | undefined, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const id = String(d.id);
  if (needle === `#${id}`) return true;
  const base = d.ref.split(/[\\/]/).pop() ?? d.ref;
  const comment = typeof d.meta?.userComment === 'string' ? d.meta.userComment : '';
  const v = deliverableVerdictOf(d);
  const verdict = v === null ? '' : `${v} ${VERDICTS.find(x => x.label === v)?.text ?? ''}`;
  const hay = [id, d.title, d.ref, base, d.kind, cardTitle ?? '', comment, verdict];
  return hay.some(x => x.toLowerCase().includes(needle));
}

/**
 * 成果物ベルトの列幅。CSS 変数 --deliv-w が真実で、ここは範囲を 1 箇所に持つための clamp だけ。
 * 非数（--deliv-w 未設定・storage の壊れた値）は既定 224 に落ちる — 呼び出し側は検査しなくてよい。
 */
export function clampDelivW(w: number): number {
  return Number.isFinite(w) ? Math.min(520, Math.max(140, Math.round(w))) : 224;
}

/**
 * サムネの大きさ。120〜1200px を 1 箇所に持ち、非数（storage の壊れた値）は既定 180 へ落ちる。
 * 真実は CSS 変数 --rv-tw で、ここは範囲の clamp だけ。
 */
export function clampDelivThumb(n: number): number {
  return Number.isFinite(n) ? Math.min(1200, Math.max(120, Math.round(n))) : 180;
}

/**
 * 成果物ベルトの高さ。真実は CSS 変数 --deliv-h で、ここは範囲（120px〜画面の7割）を 1 箇所に
 * 持つための clamp だけ。非数（--deliv-h 未設定・storage の壊れた値）は undefined = 未設定に落ちる
 * — 呼び出し側は検査しなくてよい。0 や NaN を高さにして帯を潰さないため、既定は CSS の
 * フォールバック（内容ぶん・34vh）に任せる。
 */
export function clampDelivH(h: number): number | undefined {
  const max = Math.round((globalThis.innerHeight || 900) * 0.7);
  return Number.isFinite(h) ? Math.min(max, Math.max(120, Math.round(h))) : undefined;
}

/** How many done cards show while the column is folded. */
export const DONE_PREVIEW = 2;

// ---------------------------------------------------------------- readiness
// Mirrors core/board.ts isReady/isBlocked over the loaded snapshot, so focus mode and the
// card badges agree with the domain without another round trip.

export function isClosed(card: Pick<Card, 'closedAt'>): boolean {
  return card.closedAt !== null && card.closedAt !== undefined;
}

export function isDoneColumn(s: Store, columnId: string): boolean {
  return s.columns[columnId]?.kind === 'done';
}

/**
 * 停滞: a doing-kind card nobody has moved for `days`. `movedAt` is when it entered the column.
 * Judge the column by kind, not by id — `isDoneColumn` does the same, and an id is a name.
 */
export function isStalled(
  s: Store, card: Pick<Card, 'columnId' | 'movedAt'>, days: number, now = Date.now(),
): boolean {
  if (days <= 0 || s.columns[card.columnId]?.kind !== 'doing') return false;
  const at = Date.parse(card.movedAt);
  return Number.isFinite(at) && now - at >= days * DAY_MS;
}

/** Whole days a card has sat where it is; 0 when `movedAt` is unreadable. */
export function daysSinceMoved(card: Pick<Card, 'movedAt'>, now = Date.now()): number {
  const at = Date.parse(card.movedAt);
  return Number.isFinite(at) ? Math.floor((now - at) / DAY_MS) : 0;
}
/** 全体タブの停滞バッジ: movedAt（無ければ createdAt）から 2 日以上経過した日数（floor）。未満は 0。 */
export function staleDays(card: Pick<Card, 'movedAt' | 'createdAt'>, now = Date.now()): number {
  const at = Date.parse(card.movedAt || card.createdAt);
  if (!Number.isFinite(at)) return 0;
  const age = now - at;
  return age >= 2 * 24 * 3600 * 1000 ? Math.floor(age / DAY_MS) : 0;
}

/** Open 'blocks' edges arriving at `cardId`: the blockers that have not closed yet. */
export function openBlockers(s: Store, cardId: number): Card[] {
  const out: Card[] = [];
  for (const d of s.dependencies) {
    if (d.type !== 'blocks' || d.toCard !== cardId) continue;
    const from = s.cards[cardKey(d.projectId, d.fromCard)];
    if (from && isClosed(from)) continue;
    if (from) out.push(from);
  }
  return out.sort((a, b) => a.id - b.id);
}

/** Cards this one blocks (outgoing 'blocks' edges), closed or not. */
export function blocksCards(s: Store, cardId: number): Card[] {
  const out: Card[] = [];
  for (const d of s.dependencies) {
    if (d.type !== 'blocks' || d.fromCard !== cardId) continue;
    const to = s.cards[cardKey(d.projectId, d.toCard)];
    if (to) out.push(to);
  }
  return out.sort((a, b) => a.id - b.id);
}

/** All edges touching a card (both directions, every type) — the detail dialog's list. */
export function edgesOf(s: Store, cardId: number): Dependency[] {
  return s.dependencies.filter(d => d.fromCard === cardId || d.toCard === cardId);
}

export function isBlocked(s: Store, card: Card): boolean {
  if (card.blockedReason) return true;
  return openBlockers(s, card.id).length > 0;
}

/** Not closed, not in a done column, not manually/edge blocked. */
export function isReady(s: Store, card: Card): boolean {
  if (isClosed(card)) return false;
  if (isDoneColumn(s, card.columnId)) return false;
  return !isBlocked(s, card);
}

/**
 * A2: the actor of the card's latest timeline event, projected by the server (read-only).
 * Read through this one helper so the UI keeps working when the field is absent, and so
 * `null`/`undefined` both mean "say nothing" — an empty chip would read as "unknown user".
 */
export function lastActorOf(card: Card): string | null {
  const actor = card.lastActor;
  return actor === undefined || actor === null || actor === '' ? null : actor;
}

/** 'YYYY-MM-DD' or null-last, used as the focus-mode tiebreaker after priority. */
const dueRank = (c: Card): string => c.due ?? '9999-12-31';

export function readyCards(s: Store): Card[] {
  return Object.values(s.cards)
    .filter(c => c.projectId === s.projectId && isReady(s, c))
    .sort((a, b) => b.priority - a.priority || dueRank(a).localeCompare(dueRank(b)) || a.id - b.id);
}

/** Markdown checklist progress (`- [ ]` / `- [x]`), same grammar as core/acceptance.ts. */
export function acceptanceProgress(body: string | undefined | null): { total: number; done: number } {
  // Fence-aware: a checklist inside ``` is documentation, not criteria (core does the same).
  let fenced = false;
  let total = 0;
  let done = 0;
  for (const line of String(body ?? '').split(/\r?\n/)) {
    if (/^\s{0,3}(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = /^\s{0,3}[-*]\s+\[([ xX])\]\s+(\S.*?)\s*$/.exec(line);
    if (!m) continue;
    total += 1;
    if (m[1].toLowerCase() === 'x') done += 1;
  }
  return { total, done };
}

/** ISO の日時を表示用の MM-DD HH:mm に。ブラウザ（PC）のローカル時刻で出す。 */
export function atText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Board-side text filter used by saved views with `focus` and the deliverable tab's row search.
 * `#id` is an exact id match, digits substring-match the id; title, body, owner, labels,
 * sessionId, commit and the verdict text are case-insensitive substring matches.
 */
export function cardMatches(card: Card, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  if (needle === `#${card.id}`) return true;
  const v = verdictOf(card);
  const verdict = v === null ? '' : `${v} ${VERDICTS.find(x => x.label === v)?.text ?? ''}`;
  const hay = [String(card.id), card.title, card.body ?? '', card.owner ?? '', ...(card.labels ?? []),
    card.sessionId ?? '', card.commit ?? '', verdict].join('\n').toLowerCase();
  return hay.includes(needle);
}
