// App wiring: one store, one view, no framework. Reads are GET + poll; every mutation is
// POST/PATCH/DELETE and the response card replaces the local copy.
import './styles.css';
import {
  ApiError, getMeta, getProjects, getBoard, createProject, deleteProject, createCard, moveCard, patchCard, deleteCard,
  getDeliverables, getTimeline, createDeliverable, deleteDeliverable, updateDeliverable, addDependency, removeDependency,
  patchColumn,
  getAttachments, uploadAttachment, deleteAttachment, searchBoard, getLocks, getNotifications, getGraph, getOverview,
  getLoop, startLoop, stopLoop, tickLoop, getSessions, openEvents, type EventsHandle,
} from './api.js';
import {
  STALE_DAYS_DEFAULT, clampDelivW, clampDelivH, clampDelivThumb, createStore, applySnapshot, upsertCard, resetBoard, setProjects, setMeta, vanishCard,
  revealCard, applyLocalMove, parseKey, cardKey, cardsInColumn, VERDICTS, DELIV_SORT_COLS, currentView, type CardKey, type DelivMode, type DelivSortCol, type DelivVerdict, type Pane, type SavedView, type Store, type SearchHit,
} from './store.js';
import { loopBarText, mount, renderView, showToast, type Verdict, type View } from './render.js';
import { installKeys } from './keys.js';
import { mountDetail, type DetailView } from './detail.js';
import type { DependencyType, PatchCardReq } from '../../src/shared/api.js';
import type { Card, LoopState } from '../../src/shared/dto.js';

const PROJECT_KEY = 'kb.v2.project';
const UI_KEY = 'kb.v2.ui';
const DELIV_MODE_KEY = 'kb-deliv-mode';
const DELIV_THUMB_KEY = 'kb-deliv-thumb-size';
const POLL_MS = 5000;

const store: Store = createStore();
const savedUi = readSavedUi();
store.doneOpen = savedUi.doneOpen;
store.staleDays = savedUi.staleDays;
store.delSort = savedUi.delSort;
store.delCol = savedUi.delCol;
store.delColDir = savedUi.delColDir;
store.delivFilter = savedUi.delivFilter;
store.delivQuery = savedUi.delivQuery;
store.delivVerdict = savedUi.delivVerdict;
store.delivArchiveOnly = savedUi.delivArchiveOnly;
store.pane = savedUi.pane;
store.delivMode = readDelivMode();
store.delivThumbSize = readDelivThumbSize();
const root = document.getElementById('app');
if (!root) throw new Error('#app not found');
root.textContent = '';
// 帯の列幅: mount() が帯の見出しを描く前に効かせる。中で当てると最初の一枚だけ既定幅で描かれる。
// <html> に置くのは、render の written 値と saveUi の読み取りを同じ要素に揃えるため。
document.documentElement.style.setProperty('--deliv-w', savedUi.delivW + 'px');
// 高さは未設定なら何も書かない: 帯は CSS のフォールバック（内容ぶん・上限 34vh）のまま。
if (savedUi.delivH !== undefined) document.documentElement.style.setProperty('--deliv-h', savedUi.delivH + 'px');

function describe(e: unknown): string {
  if (e instanceof ApiError) {
    const code = e.status ? `${e.code} ${e.status}` : e.code;
    return `${e.message} [${code}]`;
  }
  return e instanceof Error ? e.message : String(e);
}

function readSavedProject(): string | null {
  try { return localStorage.getItem(PROJECT_KEY); } catch { return null; }
}
function saveProject(slug: string | null): void {
  try {
    if (slug) localStorage.setItem(PROJECT_KEY, slug);
    else localStorage.removeItem(PROJECT_KEY);
  } catch { /* private mode: selection just won't persist */ }
}

/**
 * The done fold, the stale threshold and the 成果物 sort survive a reload; a missing or broken
 * value means the default. A key the UI no longer has (the old side-panel toggles) is ignored
 * rather than migrated: nothing reads it, so it costs one stale field in storage and no code.
 */
function readSavedUi(): { doneOpen: boolean; staleDays: number; delSort: 'new' | 'old'; delCol: DelivSortCol; delColDir: 'asc' | 'desc'; delivW: number; delivH: number | undefined; delivFilter: string; delivVerdict: DelivVerdict; delivQuery: string; delivArchiveOnly: boolean; pane: Pane; view: SavedView } {
  const none = { view: 'board' as const, doneOpen: false, staleDays: STALE_DAYS_DEFAULT, delSort: 'new' as const, delCol: '' as const, delColDir: 'asc' as const, delivW: clampDelivW(NaN), delivH: clampDelivH(NaN), delivFilter: '', delivVerdict: 'all' as const, delivQuery: '', delivArchiveOnly: false, pane: 'none' as const };
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(UI_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return none;
    const o = raw as Record<string, unknown>;
    return {
      doneOpen: o.doneOpen === true,
      staleDays: typeof o.staleDays === 'number' ? clampStale(o.staleDays) : STALE_DAYS_DEFAULT,
      // An unknown or missing value means the default, not the last of whatever was written.
      delSort: o.delSort === 'old' ? 'old' : 'new',
      // 未知の列・欠落は列ソートなし（id 順）へ。
      delCol: typeof o.delCol === 'string' && (DELIV_SORT_COLS as readonly string[]).includes(o.delCol) ? o.delCol as DelivSortCol : '',
      delColDir: o.delColDir === 'desc' ? 'desc' : 'asc',
      // 非数も範囲外も clampDelivW が既定と 140..520 に落とす（Number 化が境界のデコード）。
      delivW: clampDelivW(Number(o.delivW)),
      // 非数は未設定のまま（undefined）: 0 や NaN を高さにすると帯が潰れる。
      delivH: clampDelivH(Number(o.delivH)),
      // 絞込は空白だけでも意味がある（空 = 全件を並べない）。文字列以外は既定へ。
      delivFilter: typeof o.delivFilter === 'string' ? o.delivFilter : '',
      // 未知の値は「すべて」へ: 判定フィルタで全件が消えた画面から始めない。
      delivVerdict: o.delivVerdict === 'judged' || o.delivVerdict === 'unjudged' ? o.delivVerdict : 'all',
      // 検索語は文字列だけ受ける: 壊れた値で全件が消えた画面から始めない。
      delivQuery: typeof o.delivQuery === 'string' ? o.delivQuery : '',
      // 既定はオフ（通常表示）: 壊れた値・欠落でアーカイブだけの画面から始めない。
      delivArchiveOnly: o.delivArchiveOnly === true,
      // 既定は閉じている。旧保存の eventsOpen===true はイベントタブとして読む。
      pane: o.pane === 'notifications' || o.pane === 'events' ? o.pane : o.eventsOpen === true ? 'events' : 'none',
      // 未知値・欠落・非文字列は板へ: 壊れた値で存在しない面を開こうとしない。
      view: o.view === 'deliv' || o.view === 'overview' || o.view === 'graph' || o.view === 'gantt' ? o.view : 'board',
    };
  } catch { return none; }
}
function saveUi(s: Store): void {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify({
      doneOpen: s.doneOpen, staleDays: s.staleDays, delSort: s.delSort,
      // 幅の真実は CSS 変数: 控えを別に持つと必ず片方だけ古くなる。
      delivW: clampDelivW(parseFloat(document.documentElement.style.getPropertyValue('--deliv-w') ?? '')),
      // 高さも同じ: 控えを別に持つと必ず片方だけ古くなる。未設定は undefined で JSON から落ちる。
      delivH: clampDelivH(parseFloat(document.documentElement.style.getPropertyValue('--deliv-h') ?? '')),
      delivFilter: s.delivFilter, delivVerdict: s.delivVerdict, delivQuery: s.delivQuery, delivArchiveOnly: s.delivArchiveOnly, pane: s.pane, delCol: s.delCol, delColDir: s.delColDir,
      view: currentView(s),
    }));
  } catch { /* private mode: the toggles just won't persist */ }
}
/** 表示モードは別キー: 帯の幅とは寿命が違う（タブを畳んで開き直しても好みは残す）。 */
function readDelivMode(): DelivMode {
  try { return localStorage.getItem(DELIV_MODE_KEY) === 'thumb' ? 'thumb' : 'table'; } catch { return 'table'; }
}
function saveDelivMode(mode: DelivMode): void {
  try { localStorage.setItem(DELIV_MODE_KEY, mode); } catch { /* private mode: 表示の好みは残らない */ }
}
/**
 * サムネの大きさも表示モードと同じ別キー: 中列の見え方の好みで、帯の幅とは寿命が違う。
 * 欠けた値も壊れた値も clampDelivThumb が既定 180 に落とす（parseFloat('') は NaN）。
 */
function readDelivThumbSize(): number {
  try { return clampDelivThumb(parseFloat(localStorage.getItem(DELIV_THUMB_KEY) ?? '')); } catch { return clampDelivThumb(NaN); }
}
function saveDelivThumbSize(px: number): void {
  try { localStorage.setItem(DELIV_THUMB_KEY, String(px)); } catch { /* private mode: 大きさの好みは残らない */ }
}
/** 0 disables the flag; the field is one integer, so anything else snaps to the default. */
function clampStale(days: number): number {
  return Number.isFinite(days) ? Math.min(365, Math.max(0, Math.round(days))) : STALE_DAYS_DEFAULT;
}

// ---------------------------------------------------------------- loading

let boardSeq = 0;

// A delete waits out the toast: the card leaves the board at once, but the server keeps it
// until the undo window closes, so 「取り消す」 restores the same card rather than a copy.
const UNDO_MS = 6000;
// shortcut: 同時に戻せる削除は1枚だけ（トーストが1スロット）, 複数枚を戻すなら pendingDeletes を列挙する UI にする
const pendingDeletes = new Map<CardKey, { card: Card; timer: ReturnType<typeof setTimeout> }>();

/** The one place a delete is scheduled: `delay` 0 means nobody can undo it, so nobody waits. */
function scheduleDelete(key: CardKey, card: Card, delay: number): void {
  const prev = pendingDeletes.get(key);
  if (prev) clearTimeout(prev.timer); // a second delete on one card replaces its window
  vanishCard(store, key);
  pendingDeletes.set(key, { card, timer: setTimeout(() => void commitDelete(key), delay) });
}

// A burst of deletes commits one after another; each used to reload the board, the panel and the
// timeline, and the sequence guard threw all but the last answer away.
let boardReload: ReturnType<typeof setTimeout> | undefined;
function loadBoardSoon(): void {
  if (boardReload) clearTimeout(boardReload);
  boardReload = setTimeout(() => { boardReload = undefined; void loadBoard(true); }, 50);
}

function undoDelete(key: CardKey): void {
  const entry = pendingDeletes.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingDeletes.delete(key);
  // reveal first: upsertCard refuses a card the store still thinks is on its way out
  revealCard(store, key);
  if (!upsertCard(store, entry.card)) {
    // The board switched under the undo. The card is still on the board it came from.
    const name = store.projects.find(p => p.slug === entry.card.projectId)?.name ?? entry.card.projectId;
    showToast(view, `#${entry.card.id} は「${name}」に切り替わっていたので戻せなかった`);
    return;
  }
  showToast(view, `#${entry.card.id} の削除を取り消した`);
  render();
  // vanishCard dropped the card's edges; only a snapshot brings them (and the new version) back.
  void loadBoard();
}

async function commitDelete(key: CardKey): Promise<void> {
  const entry = pendingDeletes.get(key);
  if (!entry) return;
  pendingDeletes.delete(key);
  try {
    await deleteCard(entry.card.projectId, entry.card.id, { version: entry.card.version });
  } catch (e) {
    // 404 means the card is already gone, which is what this delete wanted; anything else is news.
    if (!(e instanceof ApiError && e.status === 404)) {
      // The card is still on the server, so put it back from our last copy. If this was a dropped
      // connection the loadBoard below fails too, and a board that silently lost the card lies.
      revealCard(store, key);
      upsertCard(store, entry.card);
      render();
      showToast(view, `#${entry.card.id} を削除できなかった: ${describe(e)}`, undefined, true);
    }
  } finally {
    // Stay hidden until the server answered: a poll in between would put the card back on the board.
    revealCard(store, key);
  }
  loadBoardSoon(); // dependencies/timeline changed too, not just the card
}

async function loadMeta(): Promise<void> {
  try {
    setMeta(store, await getMeta());
  } catch (e) {
    store.error = `meta: ${describe(e)}`;
  }
  render();
}

async function loadBoard(quiet = false): Promise<void> {
  const project = store.projectId;
  if (!project) return;
  const seq = ++boardSeq;
  if (!quiet) { store.loading = true; render(); }
  try {
    // Board + deliverables + history travel together: the side panel and the card badges must
    // describe the same snapshot, so they are fetched under one sequence guard.
    const [snap, del, tl] = await Promise.all([
      getBoard(project),
      getDeliverables(project).catch(() => null),
      getTimeline(project).catch(() => null),
    ]);
    if (seq !== boardSeq || store.projectId !== project) return; // stale response, wrong board
    if (!applySnapshot(store, project, snap)) {
      store.error = `ボードの応答が別プロジェクトでした (${snap?.project?.slug ?? '?'})`;
      return;
    }
    if (del) store.deliverables = del.deliverables;
    if (tl) store.timeline = tl.events;
    await loadExtras(project, seq);
    store.error = null;
    if (store.graph) await loadGraph();
    if (store.overview) await loadOverview();
  } catch (e) {
    if (seq !== boardSeq) return;
    store.error = describe(e);
  } finally {
    if (seq === boardSeq) { if (!quiet) store.loading = false; render(); }
  }
}

// ---------------------------------------------------------------- extras (v2 surfaces)
// Notifications, attachments and the loop state describe the same board snapshot, so they are
// fetched alongside it. One failing surface must not hide the board: the rest still applies.

let extrasSeq = 0;

async function loadExtras(project: string, boardToken: number): Promise<void> {
  const seq = ++extrasSeq;
  const [att, nt, lp, lk] = await Promise.allSettled([
    getAttachments(project), getNotifications(project), getLoop(project), getLocks(project),
  ]);
  if (seq !== extrasSeq || boardToken !== boardSeq || store.projectId !== project) return;
  const failed: unknown[] = [];
  if (att.status === 'fulfilled') store.attachments = att.value.attachments; else failed.push(att.reason);
  if (nt.status === 'fulfilled') store.notifications = nt.value.notifications; else failed.push(nt.reason);
  if (lp.status === 'fulfilled') store.loop = lp.value.loop; else failed.push(lp.reason);
  // A6 is decoration: a board without locks (or a server without the route) says nothing, quietly.
  store.locks = lk.status === 'fulfilled' ? lk.value.locks ?? [] : [];
  if (failed.length) {
    const message = describe(failed[0]);
    store.error = message;
    showToast(view, message);
  }
}

async function selectProject(slug: string | null): Promise<void> {
  if (store.projectId === slug) return;
  boardSeq++; // invalidate anything in flight for the previous board
  resetBoard(store, slug);
  saveProject(slug);
  saveUi(store);
  render();
  syncEvents(); // 板が変われば購読も張り直す（閉じるだけの時も同じ道）
  if (slug) await loadBoard();
}

async function loadProjects(): Promise<void> {
  try {
    const { projects } = await getProjects();
    setProjects(store, projects);
    const wanted = store.projectId ?? readSavedProject();
    const pick = projects.find(x => x.slug === wanted)?.slug ?? projects[0]?.slug ?? null;
    if (store.projectId === pick) render();
    else await selectProject(pick);
  } catch (e) {
    store.error = `projects: ${describe(e)}`;
    render();
  }
}

// ---------------------------------------------------------------- mutations

/** Runs one card-scoped mutation and reports whether the server accepted it. */
async function withPending(key: CardKey, task: () => Promise<void>): Promise<boolean> {
  store.pending.add(key);
  render();
  try {
    await task();
    store.error = null;
    return true;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    await loadBoard(); // server state wins; the optimistic edit was a guess
    return false;
  } finally {
    store.pending.delete(key);
    render();
  }
}

/** Guard every mutation: a card from another project is never sent under the current slug. */
function cardOf(key: CardKey) {
  const card = store.cards[key];
  if (!card) return null;
  const { projectId, id } = parseKey(key);
  if (projectId !== store.projectId || card.projectId !== store.projectId) return null;
  return { card, projectId, id };
}

async function doAddCard(columnId: string, title: string): Promise<boolean> {
  const project = store.projectId;
  if (!project) { showToast(view, 'プロジェクトを選んでください'); return false; }
  try {
    const { card } = await createCard({ project, title, columnId });
    // `#slug` in the title retargets the card; follow it so the card is visible where it landed.
    if (card.projectId !== project) {
      // `#slug` may name a brand-new board. Refresh the picker, then switch through
      // selectProject so resetBoard/saveProject run — assigning store.projectId here would
      // leave the old board's cards in place and forget the choice on reload.
      setProjects(store, (await getProjects()).projects);
      await selectProject(card.projectId);
      showToast(view, `#${card.id} を ${card.projectId} に追加`);
      return true;
    }
    if (upsertCard(store, card)) { store.error = null; render(); } else await loadBoard();
    return true;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    render();
    return false;
  }
}

async function doMove(key: CardKey, columnId: string): Promise<void> {
  const cur = cardOf(key);
  if (!cur) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return; }
  const { card, projectId, id } = cur;
  applyLocalMove(store, key, columnId); // optimistic; rollback happens via loadBoard on failure
  await withPending(key, async () => {
    const { card: saved } = await moveCard(projectId, id, { columnId, version: card.version });
    upsertCard(store, saved);
  });
}

async function doEdit(key: CardKey): Promise<void> {
  const cur = cardOf(key);
  if (!cur) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return; }
  const { card, projectId, id } = cur;
  const next = window.prompt('タイトル', card.title);
  if (next === null) return;
  const title = next.trim();
  if (!title || title === card.title) return;
  await withPending(key, async () => {
    const { card: saved } = await patchCard(projectId, id, { title, version: card.version });
    upsertCard(store, saved);
  });
}

async function doDelete(key: CardKey): Promise<void> {
  const cur = cardOf(key);
  if (!cur) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return; }
  const { card, id } = cur;
  if (!window.confirm(`カード #${id}「${card.title}」を削除する？`)) return;
  scheduleDelete(key, card, UNDO_MS);
  render();
  showToast(view, `カード #${id}「${card.title}」を削除`, () => undoDelete(key));
}

// shortcut: 一括削除の取り消しは無し（トーストは1スロットで N 枚を戻せない）, 戻すなら pendingDeletes を列挙する UI を作る
async function doDeleteMany(keys: CardKey[]): Promise<void> {
  const live: { key: CardKey; card: Card }[] = [];
  for (const key of keys) {
    const cur = cardOf(key);
    if (cur) live.push({ key, card: cur.card });
  }
  if (live.length === 0) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return; }
  if (!window.confirm(`カード ${live.length} 件を削除する？`)) return;
  for (const { key, card } of live) scheduleDelete(key, card, 0);
  store.selection = new Set();
  render();
  showToast(view, `${live.length} 件のカードを削除`);
}

async function doSave(key: CardKey, patch: Omit<PatchCardReq, 'version'>): Promise<boolean> {
  const cur = cardOf(key);
  if (!cur) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return false; }
  const { card, projectId, id } = cur;
  let ok = false;
  await withPending(key, async () => {
    // Version comes from the live store copy, not from the dialog's snapshot: a poll that
    // landed while the dialog was open must not turn a good save into a STALE_VERSION.
    const { card: saved } = await patchCard(projectId, id, { ...patch, version: card.version });
    upsertCard(store, saved);
    ok = true;
  });
  if (ok) await loadBoard(); // the patch may have emitted timeline events
  return ok;
}

/**
 * 判定はカードの labels を丸ごと書き換える（4つのうち1つ、無しなら他はそのまま）。
 * コメントの blur コミットとセグメントのクリックは、同じ version で2本の PATCH を出して
 * 2本目が STALE_VERSION になる。カードごとに直列化して、2本目は1本目の後の版で送る。
 */
const VERDICT_LABELS: readonly string[] = VERDICTS.map(v => v.label);
/** カードごとの保存待ち行列。先行が settle するまで次のタスクは走らない。 */
const cardChain = new Map<CardKey, Promise<unknown>>();

function afterCardSave(key: CardKey, task: () => Promise<void>): Promise<void> {
  const prev = cardChain.get(key) ?? Promise.resolve();
  const next: Promise<void> = prev.catch(() => undefined).then(task);
  cardChain.set(key, next);
  void next.finally(() => { if (cardChain.get(key) === next) cardChain.delete(key); });
  return next;
}

function doVerdict(key: CardKey, label: Verdict | null): void {
  void afterCardSave(key, async () => {
    const cur = cardOf(key);
    if (!cur) { await loadBoard(); return; }
    const labels = (cur.card.labels ?? []).filter(l => !VERDICT_LABELS.includes(l));
    if (label) labels.push(label);
    await doSave(key, { labels });
  });
}

/** コメントも同じ行列に乗る: 同じ行の判定クリックと同時に来ても、後からの方が新しい版で送られる。 */
function doComment(key: CardKey, body: string): void {
  void afterCardSave(key, async () => {
    const cur = cardOf(key);
    if (!cur) { await loadBoard(); return; }
    // 直列化で版は進んでいる: 変更が無ければ PATCH しない。
    if ((cur.card.body ?? '') === body) return;
    // 送る前に楽観的に書く。withPending の即時描画（とその間の描画）が古い store 値で
    // 欄を書き戻すと、入力が消えたうえ判定のコメント必須ゲートまで空と誤認する。
    cur.card.body = body;
    await doSave(key, { body });
  });
}

async function doAddDep(key: CardKey, toCard: number, type: DependencyType): Promise<boolean> {
  const cur = cardOf(key);
  if (!cur) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return false; }
  const { projectId, id } = cur;
  if (!store.cards[`${projectId}#${toCard}`]) { showToast(view, '対象カードが同じプロジェクトに見つかりません'); await loadBoard(); return false; }
  try {
    await addDependency({ project: projectId, fromCard: id, toCard, type });
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e)); // CYCLE / VALIDATION come back here, in the server's words
    return false;
  }
  await loadBoard();
  return true;
}

async function doRemoveDep(projectId: string, from: number, to: number, type: DependencyType): Promise<boolean> {
  if (projectId !== store.projectId) { await loadBoard(); return false; }
  try {
    await removeDependency(projectId, from, to, type);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}

/**
 * 孤立成果物をカードへ紐付ける。SSE の deliverable.updated は自クライアントには即時に届かないので、
 * 成功したら取り直す —— セルがカード側（判定つき）へ移るのはその描き直しで起きる。
 */
async function doAttachDeliverable(deliverableIds: readonly number[], cardId: number): Promise<void> {
  const project = store.projectId;
  if (!project) return;
  try {
    // 版違いを束ねたセルは 1 回の選択で全件を同じカードへ（行ごとに独立なので並列でよい）。
    await Promise.all(deliverableIds.map(id => updateDeliverable(project, id, { cardId })));
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}

/**
 * 孤立成果物の判定は行自身の meta.verdict に持つ（カードのラベルではない）。meta は丸ごと
 * 差し替えなので、今の値を読んで verdict だけ載せ替える。
 */
async function doDeliverableVerdict(deliverableId: number, verdict: Verdict | null): Promise<void> {
  const project = store.projectId;
  const d = store.deliverables.find(x => x.id === deliverableId);
  if (!project || !d) return;
  try {
    await updateDeliverable(project, deliverableId, { meta: { ...(d.meta ?? {}), verdict } });
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}

/**
 * 成果物のコメント（版ごとのユーザーコメント）を同じ PATCH の meta に載せる（#75/#112）。
 * meta は丸ごと差し替えなので、今の値を読んで userComment だけ載せ替える。
 */
async function doDeliverableComment(deliverableId: number, comment: string): Promise<void> {
  const project = store.projectId;
  const d = store.deliverables.find(x => x.id === deliverableId);
  if (!project || !d) return;
  if (String(d.meta?.userComment ?? '') === comment) return; // 変わっていない値で version を進めない
  // 楽観的に先に書く: 送信中に走った描画が古い値で欄を戻さない・直後の判定 PATCH が
  // 古い meta を丸ごと載せてコメントを消さない（meta は丸ごと差し替え）。
  const meta = { ...(d.meta ?? {}), userComment: comment };
  d.meta = meta;
  try {
    await updateDeliverable(project, deliverableId, { meta });
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}

/** 成果物の明示アーカイブ（meta.archived）を切り替える。 */
async function doDeliverableArchive(deliverableId: number, archived: boolean): Promise<void> {
  const project = store.projectId;
  const d = store.deliverables.find(x => x.id === deliverableId);
  if (!project || !d) return;
  try {
    await updateDeliverable(project, deliverableId, { meta: { ...(d.meta ?? {}), archived } });
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}

async function doAddDeliverable(title: string, cardId: number | null): Promise<boolean> {
  const project = store.projectId;
  if (!project) { showToast(view, 'プロジェクトを選んでください'); return false; }
  if (cardId === null || !store.cards[`${project}#${cardId}`]) {
    showToast(view, '対象カードが同じプロジェクトに見つかりません');
    return false;
  }
  try {
    await createDeliverable({ project, title, cardId });
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}

async function doDeleteDeliverable(projectId: string, id: number): Promise<boolean> {
  if (projectId !== store.projectId) { await loadBoard(); return false; }
  try {
    await deleteDeliverable(projectId, id);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}

async function doCreateProject(name: string): Promise<boolean> {
  try {
    const { project } = await createProject({ name });
    const { projects } = await getProjects();
    setProjects(store, projects);
    const slug = project.slug ?? project.projectId;
    await selectProject(slug);
    return true;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    render();
    return false;
  }
}

/**
 * 削除は取り消せない（timeline だけが残る）。誤クリックで消えないよう、
 * slug の打ち込みを確認にする。空のボードでも同じ手順を踏ませる。
 */
async function doDeleteProject(slug: string): Promise<boolean> {
  const p = store.projects.find(x => x.slug === slug);
  const name = p?.name || slug;
  const cards = store.projectId === slug ? Object.keys(store.cards).length : null;
  const deliv = store.projectId === slug ? store.deliverables.length : null;
  const stuff = [
    cards === null ? null : `カード ${cards} 枚`,
    deliv === null ? null : `成果物 ${deliv} 件`,
  ].filter(Boolean).join('・');
  const typed = window.prompt(
    `プロジェクト「${name}」(${slug}) を削除する。${stuff ? `${stuff}も一緒に消える。` : ''}\n` +
    `元に戻せない。続けるには slug を入力して。`,
  );
  if (typed === null) return false;
  if (typed.trim() !== slug) { showToast(view, 'slug が一致しないので削除しなかった'); return false; }
  try {
    await deleteProject(slug);
    showToast(view, `プロジェクト「${name}」を削除した`);
  } catch (e) {
    // 404 means the board is already gone, which is what this delete wanted (same as commitDelete).
    if (!(e instanceof ApiError && e.status === 404)) {
      store.error = describe(e);
      showToast(view, describe(e));
      render();
      return false;
    }
    showToast(view, `プロジェクト「${name}」は既に無かった`);
  }
  // Drop it from the picker's data right away, so the failure path below can tell whether the
  // board on screen is still one that exists.
  setProjects(store, store.projects.filter(x => x.slug !== slug));
  try {
    const { projects } = await getProjects();
    setProjects(store, projects);
    // Deleting the board you are looking at falls through to the first one; deleting another
    // must not move the view.
    if (projects.some(x => x.slug === store.projectId)) render();
    else await selectProject(projects[0]?.slug ?? null);
  } catch (e) {
    // resetBoard clears store.error, so select first and write the message after it.
    if (!store.projects.some(x => x.slug === store.projectId)) await selectProject(null);
    store.error = `projects: ${describe(e)}`;
    render();
  }
  return true;
}

// ---------------------------------------------------------------- v2 surfaces

let searchSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

async function runSearch(q: string): Promise<void> {
  const all = store.searchAll;
  const board = store.projectId;
  if (!all && !board) return;
  const seq = ++searchSeq;
  try {
    // 全板 sends no project: the hits then carry their own projectId (A1 contract).
    const { hits } = await searchBoard(all ? null : board, q, all ? 50 : 20);
    if (seq !== searchSeq || store.searchAll !== all || store.projectId !== board || store.q !== q) return; // stale
    store.hits = hits;
  } catch (e) {
    if (seq !== searchSeq) return;
    store.hits = null;
    store.error = describe(e);
    showToast(view, describe(e));
  }
  render();
}

function onSearchInput(q: string): void {
  store.q = q;
  if (searchTimer) clearTimeout(searchTimer);
  if (!q.trim()) { store.hits = null; searchSeq++; render(); return; }
  searchTimer = setTimeout(() => { void runSearch(q); }, 200);
}

function onCloseSearch(): void {
  searchSeq++; // a late response must not reopen the overlay
  store.hits = null;
  render();
}

function openCardId(projectId: string | null, id: number): void {
  const key = projectId ? cardKey(projectId, id) : null;
  if (!key || !store.cards[key]) { showToast(view, `カード #${id} はこのボードに無い`); return; }
  detail.open(key);
}

/** A1: a hit can live on another board. Switch first, then open — the board must be loaded. */
async function openHit(hit: SearchHit): Promise<void> {
  if (hit.projectId !== store.projectId) await selectProject(hit.projectId);
  store.hits = null;
  render();
  if (hit.type === 'card') openCardId(hit.projectId, hit.id);
}

/** The query is board-scoped by default; 全板 keeps the same text and re-runs it. */
function onToggleSearchAll(): void {
  store.searchAll = !store.searchAll;
  if (store.q.trim()) void runSearch(store.q);
  else render();
}

async function loadOverview(): Promise<void> {
  try {
    store.overviewRows = (await getOverview()).projects;
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  render();
}

async function loadGraph(): Promise<void> {
  const project = store.projectId;
  if (!project) return;
  try {
    const layout = await getGraph(project);
    if (store.projectId !== project) return;
    store.graphLayout = layout;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  render();
}

let lastSideTab: 'notifications' | 'events' = 'notifications';

/** One sidebar at the right edge; clicking the active tab's toggle closes it. */
function openPane(pane: Store['pane']): void {
  store.pane = store.pane === pane ? 'none' : pane;
  if (store.pane !== 'none') lastSideTab = store.pane;
  saveUi(store);
  render();
}

async function doEditColumn(columnId: string, patch: { name?: string; wipLimit?: number | null }): Promise<string | null> {
  const project = store.projectId;
  if (!project) { showToast(view, 'プロジェクトを選んでください'); return 'プロジェクト未選択'; }
  try {
    const { column } = await patchColumn(project, columnId, patch);
    if (store.projectId === project) {
      store.columns[column.id] = column;
      store.error = null;
      render();
    }
    return null;
  } catch (e) {
    const message = describe(e); // WIP_LIMIT / VALIDATION come back in the server's words
    store.error = message;
    showToast(view, message);
    render();
    return message;
  }
}

async function doLoop(action: 'start' | 'stop' | 'tick'): Promise<void> {
  const project = store.projectId;
  if (!project) return;
  let loop: LoopState;
  let next: Card | null = null;
  try {
    if (action === 'start') loop = (await startLoop(project)).loop;
    else if (action === 'stop') loop = (await stopLoop(project)).loop;
    else { const res = await tickLoop(project); loop = res.loop; next = res.nextCard; }
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    render();
    return;
  }
  if (store.projectId !== project) return;
  // start/stop/tick answer without nextTickAt: the next poll names the deadline again.
  store.loop = { ...loop, nextTickAt: null };
  store.error = null;
  if (next) upsertCard(store, next);
  if (action === 'tick') showToast(view, next ? `次は #${next.id} ${next.title}` : (loop.haltReason ?? 'ready なカードが無し'));
  render();
  if (action === 'tick') await loadBoard();
}

async function doUpload(key: CardKey, file: File): Promise<boolean> {
  const cur = cardOf(key);
  if (!cur) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return false; }
  try {
    await uploadAttachment(cur.projectId, { cardId: cur.id }, file.name, file);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}

async function doUploadEvidence(key: CardKey, file: File): Promise<boolean> {
  const cur = cardOf(key);
  if (!cur) { showToast(view, '別プロジェクトのカードです。再読み込みします。'); await loadBoard(); return false; }
  try {
    const { attachment } = await uploadAttachment(cur.projectId, { cardId: cur.id }, file.name, file);
    await createDeliverable({ project: cur.projectId, title: file.name, ref: attachment.src, cardId: cur.id });
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}

async function doUploadDeliverable(deliverableId: number, file: File): Promise<boolean> {
  const project = store.projectId;
  if (!project) { showToast(view, 'プロジェクトを選んでください'); return false; }
  try {
    await uploadAttachment(project, { deliverableId }, file.name, file);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}

async function doDeleteAttachment(projectId: string, id: number): Promise<boolean> {
  if (projectId !== store.projectId) { await loadBoard(); return false; }
  try {
    await deleteAttachment(projectId, id);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}

// ---------------------------------------------------------------- realtime (SSE)

// タブが開いている間だけ繋ぐ: 板を見ている時は 5 秒ポーリングで足りる。
let events: EventsHandle | null = null;
let eventsProject: string | null = null;

function syncEvents(): void {
  const want = (store.deliv || store.pane === 'events') && store.projectId ? store.projectId : null;
  if (events && eventsProject === want) return;
  events?.close();
  events = null;
  eventsProject = want;
  if (!want) return;
  events = openEvents(
    want,
    () => { if (store.projectId === want) loadBoardSoon(); },
    () => {
      // 2回続けて切れた: 再接続は諦めて、ポーリング表示に任せる（トーストは1回だけ）。
      events = null;
      eventsProject = null;
      showToast(view, 'リアルタイム接続が切れたのでポーリング表示に切り替えます');
    },
  );
}


// ---------------------------------------------------------------- boot

const view: View = mount(root, {
  onProject: (slug) => {
    store.overview = false;
    void selectProject(slug || null);
    saveUi(store);
  },
  onCreateProject: doCreateProject,
  onDeleteProject: (slug) => { void doDeleteProject(slug); },
  onAddCard: doAddCard,
  onMove: (key, columnId) => { void doMove(key, columnId); },
  onEdit: (key) => { void doEdit(key); },
  onDelete: (key) => { void doDelete(key); },
  onSelect: keys => { store.selection = new Set(keys); render(); },
  onDeleteMany: keys => { void doDeleteMany(keys); },
  onSetPriority: (key, priority) => { void doSave(key, { priority }); },
  onOpen: key => detail.open(key),
  // #61: 焦点の面は全面。開いているペインが右端を覆ったままにしない。
  onToggleFocus: () => { store.focus = !store.focus; if (store.focus) store.pane = 'none'; render(); },
  onToggleDone: () => {
    store.doneOpen = !store.doneOpen;
    saveUi(store);
    render();
  },
  onStaleDays: days => {
    store.staleDays = clampStale(days);
    saveUi(store);
    render();
  },
  onDelSort: sort => {
    // v1 と同じく保存してから描く: 次のリロードで戻らないように
    store.delSort = sort;
    store.delCol = '';
    saveUi(store);
    render();
  },
  onDelCol: col => {
    if (store.delCol === col) store.delColDir = store.delColDir === 'asc' ? 'desc' : 'asc';
    else { store.delCol = col; store.delColDir = 'asc'; }
    saveUi(store);
    render();
  },
  // ドラッグを離した時とキーで動かした時だけ呼ばれる（pointermove では呼ばない）。
  onDelivWidth: () => saveUi(store),
  onDelivHeight: () => saveUi(store),
  onDeleteDeliverable: (projectId, id) => { void doDeleteDeliverable(projectId, id); },
  onSearch: q => onSearchInput(q),
  onCloseSearch,
  onOpenCard: id => openCardId(store.projectId, id),
  onOpenHit: hit => { void openHit(hit); },
  onToggleSearchAll,
  onToggleGantt: () => {
    store.gantt = !store.gantt;
    if (store.gantt) { store.overview = false; store.graph = false; store.pane = 'none'; }
    saveUi(store);
    render();
  },
  onGanttScale: scale => { store.ganttScale = scale; render(); },
  onTogglePane: pane => openPane(pane),
  onToggleOverview: () => {
    store.overview = !store.overview;
    if (store.overview) { store.pane = 'none'; store.gantt = false; }
    saveUi(store);
    if (store.overview) void loadOverview(); else render();
  },
  onToggleGraph: () => {
    store.graph = !store.graph;
    if (store.graph) { store.overview = false; store.gantt = false; store.pane = 'none'; }
    saveUi(store);
    render();
    if (store.graph) void loadGraph();
  },
  onEditColumn: (columnId, patch) => doEditColumn(columnId, patch),
  onLoop: action => { void doLoop(action); },
  onSideTab: tab => {
    store.pane = tab;
    lastSideTab = tab;
    saveUi(store);
    syncEvents();
    render();
  },
  onToggleSide: () => {
    store.pane = store.pane !== 'none' ? 'none' : lastSideTab;
    saveUi(store);
    syncEvents();
    render();
  },
  onToggleBoard: () => {
    store.overview = false;
    store.graph = false;
    store.gantt = false;
    store.deliv = false;
    store.focus = false;
    saveUi(store);
    syncEvents();
    render();
  },
  onToggleDeliv: () => {
    store.deliv = !store.deliv;
    // 板と同じ排他面: 他の全面表示が開いていたら畳む（両方出すと下で板が覗く）。
    if (store.deliv) { store.overview = false; store.graph = false; store.gantt = false; store.pane = 'none'; }
    saveUi(store);
    syncEvents();
    render();
    if (store.deliv) void loadBoard();
  },
  onDelivFilter: text => {
    store.delivFilter = text;
    saveUi(store);
    render();
  },
  onDelivQuery: text => {
    store.delivQuery = text;
    saveUi(store);
    // 描き直すのは一覧だけ。検索入力は組み直さないのでフォーカスとキャレットが残る。
    render();
  },
  onDelivVerdict: v => {
    store.delivVerdict = v;
    if (v === 'all') store.delivArchiveOnly = false;
    saveUi(store);
    render();
  },
  onToggleDelivArchive: () => {
    store.delivArchiveOnly = !store.delivArchiveOnly;
    saveUi(store);
    render();
  },
  onDelivMode: mode => {
    store.delivMode = mode;
    saveDelivMode(mode);
    render();
  },
  onDelivThumbSize: n => {
    store.delivThumbSize = clampDelivThumb(n);
    saveDelivThumbSize(store.delivThumbSize);
    // 再描画なし: グリッドの列幅とサムネ高さの真実は CSS 変数 --rv-tw（render 側が書いた値を上書きしない）。
    view.delivThumbs.style.setProperty('--rv-tw', store.delivThumbSize + 'px');
  },
  onVerdict: (key, label) => doVerdict(key, label),
  onComment: doComment,
  onAttachDeliverable: (deliverableIds, cardId) => { void doAttachDeliverable(deliverableIds, cardId); },
  onDeliverableVerdict: (deliverableId, verdict) => { void doDeliverableVerdict(deliverableId, verdict); },
  onDeliverableComment: (deliverableId, comment) => { void doDeliverableComment(deliverableId, comment); },
  onDeliverableArchive: (deliverableId, archived) => { void doDeliverableArchive(deliverableId, archived); },
  onToggleFocusQuery: on => { store.qFocus = on; render(); },
});

const detail: DetailView = mountDetail(root, {
  onSave: doSave,
  onSaveHandover: (key, handover) => {
    void afterCardSave(key, async () => {
      const cur = cardOf(key);
      if (!cur) { await loadBoard(); return; }
      if ((cur.card.handover ?? '') === handover) return;
      await doSave(key, { handover });
    });
  },
  onAddDep: doAddDep,
  onRemoveDep: (projectId, from, to, type) => doRemoveDep(projectId, from, to, type),
  onAddDeliverable: doAddDeliverable,
  onDeleteDeliverable: doDeleteDeliverable,
  onMove: (key, columnId) => { void doMove(key, columnId); },
  onDelete: key => { void doDelete(key); },
  onUploadAttachment: (key, file) => doUpload(key, file),
  onUploadEvidence: (key, file) => doUploadEvidence(key, file),
  onDeleteAttachment: (projectId, id) => doDeleteAttachment(projectId, id),
  onUploadDeliverableAttachment: (deliverableId, file) => doUploadDeliverable(deliverableId, file),
  onSessions: projectId => getSessions(projectId).then(r => r.sessions),
  notify: message => showToast(view, message),
});

// v1's global keys (web/dash/_app.js:1862). One listener; the surfaces above keep their own Esc.
installKeys({
  selected: () => [...store.selection],
  onSelect: keys => { store.selection = new Set(keys); render(); },
  onOpen: key => detail.open(key),
  doingFirst: () => {
    const id = store.columnOrder.find(c => store.columns[c]?.kind === 'doing');
    const card = id === undefined ? undefined : cardsInColumn(store, id)[0];
    return card ? cardKey(card.projectId, card.id) : null;
  },
});

// サムネの大きさは保存値から: render の初期値（180）を、スライダーと CSS 変数の両方で上書きする。
view.delivThumb.value = String(store.delivThumbSize);
view.delivThumbs.style.setProperty('--rv-tw', store.delivThumbSize + 'px');

/** スクロールする面。更新のたびに先頭へ跳ねると、読みかけの位置が消える。 */
const SCROLLERS = '.rv-main,.rv-cards,.rv-ev,.board,.cards';
/** 外部更新の描画を保留したか。保留は溜めず、条件が消えたら 1 回だけ最新で描く。 */
let renderPending = false;

/** コメント入力中とダイアログ表示中は描かない: 入力の途中と読書を外部更新で壊さない。 */
function holdRender(): boolean {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && active.classList.contains('rv-body')) return true;
  return document.querySelector('dialog[open]') !== null;
}

/** 保留分を流す。条件がまだ続いているなら何もしない（次の focusout / close で再度呼ばれる）。 */
function flushRender(): void {
  if (!renderPending || holdRender()) return;
  render();
}

function render(): void {
  renderPending = false;
  if (holdRender()) { renderPending = true; return; }
  const keep = [...document.querySelectorAll<HTMLElement>(SCROLLERS)];
  const tops = keep.map(n => n.scrollTop);
  const y = window.scrollY;
  renderView(view, store);
  detail.render(store, store.projects);
  keep.forEach((n, i) => { if (n.scrollTop !== tops[i]) n.scrollTop = tops[i]; });
  if (window.scrollY !== y) window.scrollTo(window.scrollX, y);
}

// 保留分はフォーカスが外れた / ダイアログが閉じた瞬間に流す（close は bubble しないので capture）。
document.addEventListener('focusout', ev => {
  if (ev.target instanceof HTMLElement && ev.target.classList.contains('rv-body')) setTimeout(flushRender, 0);
});
document.addEventListener('close', () => setTimeout(flushRender, 0), true);

async function boot(): Promise<void> {
  render();
  await Promise.allSettled([loadMeta(), loadProjects()]);
  // loadProjects -> selectProject -> resetBoard drops deliv/graph/gantt, so restore the saved
  // view only after the project is chosen. No project means the board is the only safe surface.
  if (store.projectId) {
    switch (savedUi.view) {
      case 'deliv': store.deliv = true; syncEvents(); render(); void loadBoard(); break;
      case 'overview': store.overview = true; store.pane = 'none'; render(); void loadOverview(); break;
      case 'graph': store.graph = true; store.pane = 'none'; render(); void loadGraph(); break;
      case 'gantt': store.gantt = true; store.pane = 'none'; render(); break;
      default: break;
    }
  }
  saveUi(store);
}

void boot();

setInterval(() => { if (!document.hidden) void loadBoard(true); }, POLL_MS);
// The loop countdown ticks faster than the poll, and only its own text changes: no re-fetch.
setInterval(() => {
  if (document.hidden || !store.loop) return;
  view.loopText.textContent = loopBarText(store.loop);
}, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  void loadBoard(true);
});
window.addEventListener('focus', () => { void loadBoard(true); });
