// Card detail dialog: the fields the board card cannot fit (owner/due/priority/blocked reason),
// the dependency editor, linked deliverables, and this card's slice of the timeline.
// Everything here is project-scoped through the composite CardKey — a bare id never crosses the wire.
import type { Attachment, Card, Dependency, Deliverable } from '../../src/shared/dto.js';
import type { ProjectRef } from '../../src/shared/api.js';
import type { TimelineEvent } from '../../src/shared/events.js';
import type { DependencyType, PatchCardReq, SessionRef } from '../../src/shared/api.js';
import {
  acceptanceProgress, cardKey, edgesOf, isClosed, keyOf, lastActorOf, parseKey, type CardKey, type Store,
} from './store.js';
import { attachmentSrc, attachmentViewSrc } from './api.js';
import { attachmentItems, deliverableItems, sharedViewer } from './viewer.js';

/** The server sniffs bytes anyway; this is only to fail fast with a friendlier sentence. */
const ATTACH_ACCEPT = 'image/*,application/pdf,video/*,audio/*,.md,.txt,.csv,.json,.log,.yaml,.yml,.zip';

export interface DetailHandlers {
  /** Resolves false when the API rejected the patch (details stay open). */
  onSave(key: CardKey, patch: Omit<PatchCardReq, 'version'>): Promise<boolean>;
  /** Handover memo commits on blur/Enter like the board comment input. */
  onSaveHandover(key: CardKey, handover: string): void;
  onAddDep(key: CardKey, toCard: number, type: DependencyType): Promise<boolean>;
  onRemoveDep(projectId: string, from: number, to: number, type: DependencyType): Promise<boolean>;
  onAddDeliverable(title: string, cardId: number | null): Promise<boolean>;
  onDeleteDeliverable(projectId: string, id: number): Promise<boolean>;
  onMove(key: CardKey, columnId: string): void;
  onDelete(key: CardKey): void;
  /** Resolves false when the upload was rejected; the picker is cleared either way. */
  onUploadAttachment(key: CardKey, file: File): Promise<boolean>;
  /** Upload one file as evidence: attachment + linked deliverable (title = file name, ref = attachment.src). */
  onUploadEvidence(key: CardKey, file: File): Promise<boolean>;
  onDeleteAttachment(projectId: string, id: number): Promise<boolean>;
  onUploadDeliverableAttachment(deliverableId: number, file: File): Promise<boolean>;
  /** The pi sessions of this board's cwd, for the session-name picker. */
  onSessions(projectId: string): Promise<SessionRef[]>;
  notify(message: string): void;
}

export interface DetailView {
  readonly openKey: CardKey | null;
  open(key: CardKey): void;
  close(): void;
  render(s: Store, projects: ProjectRef[]): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function field(label: string, input: HTMLElement): HTMLElement {
  const wrap = el('label', 'f');
  wrap.append(el('span', 'f-l', label), input);
  return wrap;
}

/** Read-only metadata row, same label/value styling as the editable fields. */
function metaRow(label: string, value: HTMLElement): HTMLElement {
  const wrap = el('div', 'f');
  wrap.append(el('span', 'f-l', label), value);
  return wrap;
}

/** ISO timestamp as YYYY-MM-DD HH:mm; missing value reads as なし. */
function dateText(iso: string | null | undefined): string {
  if (!iso) return 'なし';
  return iso.slice(0, 16).replace('T', ' ');
}

const SESSION_LIST_ID = 'kb-session-names';

/** What a candidate looks like: its own name plus the id's head, so same-named sessions stay apart. */
export function sessionLabelOf(s: SessionRef): string {
  return `${s.name}（id:${s.id.slice(0, 8)}）`;
}

/** What the picker shows: the session's own label when the id matches one, else the id's head. */
function sessionLabel(card: Card | null, list: SessionRef[]): string {
  const id = card?.sessionId ?? null;
  if (!id) return '';
  const hit = list.find(s => s.id === id);
  return hit ? sessionLabelOf(hit) : id.slice(0, 8);
}

/**
 * A known label (or a bare name, typed before labels carried the id) maps to its id, an empty field
 * clears the session, and an unknown name is a new session: pi mints that id at wake, so the card
 * keeps none (and the user is told).
 */
export function sessionIdOfInput(value: string, card: Card | null, list: SessionRef[], unknown: () => void): string | null {
  const wanted = value.trim();
  if (wanted === '') return null;
  // The card's own label first: it is the string this dialog put in the field, and a session named
  // like an 8-char id must not take it. A card whose session is not in the list (it is a doll, or
  // past the scan window) shows — and keeps — its bare prefix here.
  const prefix = card?.sessionId?.slice(0, 8) ?? null;
  if (wanted === sessionLabel(card, list) || (prefix !== null && wanted === prefix)) return card?.sessionId ?? null;
  const hit = list.find(s => sessionLabelOf(s) === wanted) ?? list.find(s => s.name === wanted);
  if (hit) return hit.id;
  unknown();
  return null;
}

export function mountDetail(root: HTMLElement, h: DetailHandlers): DetailView {
  let key: CardKey | null = null;
  let snapshot: Card | null = null;
  // Bumped by open() and close(): a list that answers an older request must not repaint the picker.
  let picker = 0;
  // The card stores a session id; the picker shows names, so this is what a name resolves against.
  let sessions: SessionRef[] = [];

  const dlg = el('dialog', 'detail');
  const head = el('div', 'd-h');
  const heading = el('h2', 'd-title');
  // A2: the full actor, one size up from the card chip. Empty when the server has no name.
  const actorLine = el('div', 'd-actor');
  actorLine.hidden = true;
  const closeBtn = el('button', 'ic', '×');
  closeBtn.type = 'button';
  closeBtn.title = '閉じる';
  head.append(heading, actorLine, closeBtn);

  const title = el('input', 'f-title');
  title.placeholder = 'タイトル';
  title.required = true;
  const prio = el('input', 'f-prio');
  prio.type = 'number';
  prio.step = '1';
  // #61: 生の数値入力に意味を与える。保存値の意味（大きいほど前、0=通常）は変えない。
  prio.min = '-99';
  prio.max = '99';
  const prioBox = el('div', 'f-box');
  prioBox.append(prio, el('span', 'f-hint', '大きいほど前、0=通常'));
  const owner = el('input', 'f-owner');
  owner.placeholder = '未割当';
  // #61: type=date はロケール表記（ヘッドレスでは 12/20/2026）になり、YYYY-MM-DD を保存する
  // 約束と目が食い違う。テキストで ISO を出し、カレンダーは横のボタンから開く。
  const due = el('input', 'f-due');
  due.type = 'text';
  due.placeholder = 'YYYY-MM-DD';
  due.inputMode = 'numeric';
  due.pattern = '[0-9]{4}-[0-9]{2}-[0-9]{2}';
  const duePick = el('input', 'f-due-pick');
  duePick.type = 'date';
  duePick.tabIndex = -1;
  duePick.setAttribute('aria-label', 'カレンダーから期限を選ぶ');
  const dueBtn = el('button', 'ic', '📅');
  dueBtn.type = 'button';
  dueBtn.title = 'カレンダーから選ぶ';
  const dueBox = el('div', 'f-due-box');
  dueBox.append(due, dueBtn, duePick);
  dueBtn.addEventListener('click', () => {
    duePick.value = due.value.trim().length === 10 ? due.value.trim() : '';
    try { duePick.showPicker(); } catch { /* 古いブラウザ: 入力欄はそのまま使える */ }
  });
  duePick.addEventListener('change', () => { if (duePick.value) due.value = duePick.value; });
  const blocked = el('input', 'f-blocked');
  blocked.placeholder = '理由があれば入力（空で解除）';
  const body = el('textarea', 'f-body');
  body.rows = 7;
  body.placeholder = 'メモ・受け入れ条件（- [ ] 項目）';
  const handover = el('textarea', 'f-body');
  handover.rows = 4;
  handover.placeholder = '次のセッションへの引き継ぎ…';
  handover.dataset.saved = '';
  const commitHandover = (): void => {
    if (!key || handover.value === handover.dataset.saved) return;
    handover.dataset.saved = handover.value;
    h.onSaveHandover(key, handover.value);
  };
  handover.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); commitHandover(); }
  });
  handover.addEventListener('blur', commitHandover);
  const accHint = el('div', 'acc-hint');
  const sessionPick = el('input', 'f-session');
  sessionPick.placeholder = '空なら新規セッション';
  sessionPick.setAttribute('list', SESSION_LIST_ID);
  const sessionOpts = el('datalist');
  sessionOpts.id = SESSION_LIST_ID;
  const metaSession = el('span');
  const metaUpdated = el('span');
  const metaMoved = el('span');
  const metaCommit = el('span');

  const grid = el('div', 'd-grid');
  grid.append(
    field('タイトル', title),
    field('優先度', prioBox),
    field('担当', owner),
    field('期限', dueBox),
    field('ブロック理由', blocked),
    field('セッション', sessionPick),
    field('本文', body),
    field('引き継ぎメモ', handover),
    metaRow('セッション', metaSession),
    metaRow('更新', metaUpdated),
    metaRow('移動', metaMoved),
    metaRow('commit', metaCommit),
  );
  grid.append(accHint, sessionOpts);

  // ---- dependencies
  const depSec = el('section', 'd-sec');
  depSec.append(el('h3', undefined, '依存関係'));
  const depList = el('div', 'd-deps');
  const depForm = el('form', 'd-depadd');
  const depTarget = el('select');
  depTarget.setAttribute('aria-label', 'dependency target');
  const depType = el('select');
  for (const [v, t] of [['blocks', 'ブロックする'], ['relates', '関連']] as const) {
    const o = el('option', undefined, t);
    o.value = v;
    depType.append(o);
  }
  const depAdd = el('button', undefined, '追加');
  depAdd.type = 'submit';
  depForm.append(el('span', 'f-l', '対象'), depTarget, depType, depAdd);
  depForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!key) return;
    const to = Number(depTarget.value);
    if (!Number.isFinite(to) || to <= 0) return;
    void h.onAddDep(key, to, depType.value as DependencyType).then(ok => { if (ok) h.notify('依存を追加した'); });
  });
  depSec.append(depList, depForm);

  // ---- deliverables
  const dvSec = el('section', 'd-sec');
  dvSec.append(el('h3', undefined, '成果物'));
  const dvList = el('div', 'd-dvs');
  const dvForm = el('form', 'd-dvadd');
  const dvTitle = el('input');
  dvTitle.placeholder = 'このカードに紐づく成果物';
  dvTitle.setAttribute('aria-label', 'add deliverable for card');
  const dvAdd = el('button', undefined, '追加');
  dvAdd.type = 'submit';
  dvForm.append(dvTitle, dvAdd);
  dvForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!key) return;
    const t = dvTitle.value.trim();
    if (!t) return;
    const id = parseKey(key).id;
    void h.onAddDeliverable(t, id).then(ok => { if (ok) dvTitle.value = ''; });
  });
  dvSec.append(dvList, dvForm);

  // ---- per-card history
  const tlSec = el('section', 'd-sec');
  tlSec.append(el('h3', undefined, 'このカードの履歴'));
  const tlList = el('div', 'd-tl');

  // ---- attachments (the server sniffs the bytes; this list just filters the file picker)
  const atSec = el('section', 'd-sec');
  atSec.append(el('h3', undefined, '添付ファイル'));
  const atList = el('div', 'd-atts');
  const atPick = el('input', 'd-file');
  atPick.type = 'file';
  atPick.accept = ATTACH_ACCEPT;
  atPick.setAttribute('aria-label', 'ファイルを添付');
  atPick.addEventListener('change', () => {
    const file = atPick.files?.[0];
    if (!file || !key) return;
    const k = key;
    void h.onUploadAttachment(k, file).then(ok => { atPick.value = ''; if (ok) h.notify('ファイルを添付した'); });
  });
  // 証跡ワンクリック添付: 隠し input をボタンで開き、アップロード中は busy にする。
  const evBtn = el('button', 'ghost ev-btn', '証跡を添付');
  evBtn.type = 'button';
  const evPick = el('input', 'd-file ev-file');
  evPick.type = 'file';
  evPick.accept = ATTACH_ACCEPT;
  evPick.hidden = true;
  evPick.setAttribute('aria-label', '証跡を添付');
  evBtn.addEventListener('click', () => evPick.click());
  evPick.addEventListener('change', () => {
    const file = evPick.files?.[0];
    if (!file || !key) return;
    const k = key;
    evBtn.disabled = true;
    evBtn.textContent = 'アップロード中…';
    void h.onUploadEvidence(k, file).then(ok => { if (ok) h.notify('証跡を添付した'); })
      .finally(() => { evBtn.disabled = false; evBtn.textContent = '証跡を添付'; evPick.value = ''; });
  });
  atSec.append(atList, atPick, evBtn, evPick);

  // ---- footer
  const foot = el('div', 'd-foot');
  const moveSel = el('select');
  moveSel.setAttribute('aria-label', 'move to column');
  const delBtn = el('button', 'danger', '削除');
  delBtn.type = 'button';
  const cancelBtn = el('button', 'ghost', '閉じる');
  cancelBtn.type = 'button';
  const saveBtn = el('button', 'primary', '保存');
  saveBtn.type = 'button';
  foot.append(el('div', 'grow'), moveSel, delBtn, cancelBtn, saveBtn);

  dlg.append(head, grid, depSec, dvSec, atSec, tlSec, foot);
  root.append(dlg);
  // #16/#19: one viewer for the whole dialog, opened directly — no handler, no new tab. It lives in
  // the top layer next to this dialog, so Esc closes the viewer and leaves the card open.
  const viewer = sharedViewer();

  /** ←/→ walk the strip the thumbnail lives in, which is v1's lbList (every .thumb in the lightbox). */
  const openStrip = (projectId: string, list: Attachment[]) => {
    const images = list.filter(a => a.mime.startsWith('image/'));
    const items = attachmentItems(projectId, images);
    return (a: { id: number }) => viewer.open(items, images.findIndex(x => x.id === a.id));
  };

  const close = () => {
    key = null;
    snapshot = null;
    picker++;
    if (dlg.open) dlg.close();
  };
  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });

  saveBtn.addEventListener('click', () => {
    if (!key) return;
    const t = title.value.trim();
    if (!t) { h.notify('タイトルは空にできない'); title.focus(); return; }
    const p = Number(prio.value);
    const patch: Omit<PatchCardReq, 'version'> = {
      title: t,
      priority: Number.isFinite(p) ? Math.trunc(p) : 0,
      owner: owner.value.trim() || null,
      due: due.value.trim() || null,
      blockedReason: blocked.value.trim() || null,
      sessionId: sessionIdOfInput(sessionPick.value, currentCard(key), sessions,
        () => h.notify('その名前のセッションは無い。新規セッションとして起動する')),
      body: body.value,
      handover: handover.value,
    };
    void h.onSave(key, patch).then(ok => { if (ok) { h.notify('保存した'); close(); } });
  });

  delBtn.addEventListener('click', () => {
    const k = key;
    if (!k) return;
    if (!window.confirm('このカードを削除する？')) return;
    h.onDelete(k);
    close();
  });

  moveSel.addEventListener('change', () => {
    if (!key || !moveSel.value) return;
    h.onMove(key, moveSel.value);
    moveSel.value = '';
  });

  const open = (k: CardKey) => {
    const parsed = parseKey(k);
    const card = currentCard(k);
    if (!card) { h.notify(`カード #${parsed.id} が見つからない`); return; }
    key = k;
    snapshot = card;
    heading.textContent = `#${card.id} ${card.title}`;
    title.value = card.title;
    prio.value = String(card.priority);
    owner.value = card.owner ?? '';
    due.value = card.due ?? '';
    blocked.value = card.blockedReason ?? '';
    body.value = card.body ?? '';
    handover.value = card.handover ?? '';
    handover.dataset.saved = handover.value;
    // The field starts as the id's 8-char prefix — the same string this dialog resolves back to the
    // card's id — so a save made before the list arrives keeps the session instead of clearing it.
    sessions = [];
    sessionOpts.replaceChildren();
    sessionPick.value = card.sessionId?.slice(0, 8) ?? '';
    const openedAs = k;
    const req = ++picker;
    void h.onSessions(parsed.projectId).then(list => {
      // Only the newest request may paint: reopening the same card twice would otherwise let the
      // first answer win the picker while the field already shows the second one's label.
      if (req !== picker) return;
      sessions = list;
      sessionOpts.replaceChildren(...list.map(s => {
        const o = el('option');
        o.value = sessionLabelOf(s);
        return o;
      }));
      // A field the user has already typed in keeps their text; only an untouched prefix becomes
      // the full label. (Typing the prefix by hand lands on the same id, so this is idempotent.)
      const c = currentCard(openedAs);
      if (sessionPick.value === (c?.sessionId?.slice(0, 8) ?? '')) sessionPick.value = sessionLabel(c, list);
    }).catch(() => { if (req === picker) h.notify('セッション一覧を取れなかった。id の 8 桁で入力できる'); });
    if (store) paint(store, card);
    if (!dlg.open) dlg.showModal();
    title.focus();
  };

  // The dialog reads the live store so a poll landing while it is open never shows dead data.
  let store: Store | null = null;
  function currentCard(k: CardKey): Card | null {
    return store?.cards[k] ?? snapshot;
  }

  function renderDeps(s: Store, card: Card) {
    const edges = edgesOf(s, card.id);
    depList.textContent = '';
    if (!edges.length) depList.append(el('div', 'd-empty', '依存なし'));
    for (const e of edges) {
      const outgoing = e.fromCard === card.id;
      const otherId = outgoing ? e.toCard : e.fromCard;
      const other = s.cards[cardKey(s.projectId as string, otherId)];
      const row = el('div', 'd-dep');
      let label = '関連';
      if (e.type === 'blocks') label = outgoing ? 'ブロックする' : 'ブロックされている';
      row.append(el('span', `chip kind${e.type === 'relates' ? ' rel' : ''}`, label));
      const name = el('span', 'd-dep-name', other ? `#${other.id} ${other.title}` : `#${otherId}（不在）`);
      name.title = name.textContent;
      row.append(name);
      if (e.type === 'blocks' && !outgoing && other && !isClosed(other)) row.append(el('span', 'chip warn', '未完了'));
      const rm = el('button', 'ic', '×');
      rm.type = 'button';
      rm.title = '依存を解除';
      rm.addEventListener('click', () => {
        void h.onRemoveDep(e.projectId, e.fromCard, e.toCard, e.type).then(ok => { if (ok) h.notify('依存を解除した'); });
      });
      row.append(rm);
      depList.append(row);
    }
  }

  function renderDepsPicker(s: Store, card: Card) {
    const prev = depTarget.value;
    depTarget.textContent = '';
    for (const id of s.columnOrder) {
      for (const c of Object.values(s.cards)) {
        if (c.columnId !== id || c.projectId !== s.projectId || c.id === card.id) continue;
        const o = el('option', undefined, `#${c.id} ${c.title}`);
        o.value = String(c.id);
        depTarget.append(o);
      }
    }
    if (prev && depTarget.querySelector(`option[value="${prev}"]`)) depTarget.value = prev;
  }

  const docLabel = (mime: string): string => {
    if (mime === 'application/pdf') return 'PDF';
    if (mime.startsWith('video/')) return '動画';
    if (mime.startsWith('audio/')) return '音声';
    if (mime.includes('zip')) return 'ZIP';
    return '文書';
  };

  function thumb(
    a: { id: number; name: string; mime: string; size: number },
    projectId: string,
    onRemove?: () => Promise<boolean>,
    onOpen?: () => void,
  ): HTMLElement {
    const wrap = el('span', 'thumb-w');
    if (a.mime.startsWith('image/')) {
      const img = el('img', 'thumb');
      img.src = attachmentSrc(projectId, a.id);
      img.alt = a.name;
      img.title = a.name;
      if (onOpen) img.addEventListener('click', onOpen);
      wrap.append(img);
    } else {
      // Only images paint in the strip; everything else opens through the shared /view wrapper.
      const link = el('a', 'thumb doc');
      link.href = attachmentViewSrc(projectId, a.id);
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = docLabel(a.mime);
      link.title = `${a.name}（${Math.max(1, Math.round(a.size / 1024))} KB）`;
      wrap.append(link);
    }
    if (onRemove) {
      const rm = el('button', 'ic thumb-x', '×');
      rm.type = 'button';
      rm.title = `${a.name} を外す`;
      rm.addEventListener('click', () => {
        // Hide first: the <img> would otherwise re-request bytes the server already dropped (404 in console).
        wrap.classList.add('gone');
        void onRemove().then(ok => { if (!ok) wrap.classList.remove('gone'); });
      });
      wrap.append(rm);
    }
    return wrap;
  }

  // Signatures: paint() runs on every board poll, so rebuilding these lists unconditionally
  // dropped focus and swallowed clicks that were in flight (pointerdown → rebuild → no click).
  const sigs = { att: '', dv: '', tl: '' };

  function renderAttachments(s: Store, card: Card) {
    const mine = s.attachments.filter(a => a.cardId === card.id);
    const sig = `${card.id}|${mine.map(a => `${a.id}:${a.name}`).join(',')}`;
    if (sigs.att === sig) return;
    sigs.att = sig;
    atList.textContent = '';
    if (!mine.length) atList.append(el('div', 'd-empty', '添付なし'));
    const openAtt = openStrip(card.projectId, mine);
    for (const a of mine) {
      atList.append(thumb(a, card.projectId, () => h.onDeleteAttachment(card.projectId, a.id).then(ok => {
        if (ok) h.notify('添付を外した');
        return ok;
      }), () => openAtt(a)));
    }
  }

  function renderDeliverables(s: Store, card: Card) {
    const mine: Deliverable[] = s.deliverables.filter(d => d.cardId === card.id);
    const sig = `${card.id}|${mine.map(d => `${d.id}:${d.title}:${d.ref ?? ''}`).join(',')}|${s.attachments.filter(a => a.deliverableId !== null).map(a => `${a.id}:${a.deliverableId}`).join(',')}`;
    if (sigs.dv === sig) return;
    sigs.dv = sig;
    dvList.textContent = '';
    if (!mine.length) dvList.append(el('div', 'd-empty', '紐づく成果物なし'));
    // A ref is what makes a deliverable openable; note-only rows keep their title and nothing else.
    const viewable = mine.filter(d => d.ref);
    const items = deliverableItems(viewable);
    for (const d of mine) {
      const row = el('div', 'd-dv');
      const t = el('span', 'd-dv-title', d.title);
      t.title = d.title;
      row.append(el('span', 'chip kind', d.kind), t);
      if (d.ref) {
        // Same regression as the panel: the ref has to open, not just print — and #19 says in a
        // dialog, not a new tab.
        const btn = el('button', 'chip v-open', d.ref.split(/[\\/]/).pop() || d.ref);
        btn.type = 'button';
        btn.title = d.ref;
        btn.addEventListener('click', () => viewer.open(items, viewable.indexOf(d)));
        row.append(btn);
      }
      const rm = el('button', 'ic', '×');
      rm.type = 'button';
      rm.title = '成果物を削除';
      rm.addEventListener('click', () => { void h.onDeleteDeliverable(d.projectId, d.id); });
      row.append(rm);
      dvList.append(row);

      // Images attached to the deliverable itself (keyed by deliverableId, not cardId).
      const atts = s.attachments.filter(a => a.deliverableId === d.id);
      const strip = el('div', 'd-dv-atts');
      const openAtt = openStrip(d.projectId, atts);
      for (const a of atts) {
        strip.append(thumb(a, d.projectId, () => h.onDeleteAttachment(d.projectId, a.id).then(ok => {
          if (ok) h.notify('添付を外した');
          return ok;
        }), () => openAtt(a)));
      }
      const pick = el('input', 'd-file sm');
      pick.type = 'file';
      pick.accept = ATTACH_ACCEPT;
      pick.setAttribute('aria-label', `${d.title} にファイルを添付`);
      pick.addEventListener('change', () => {
        const f = pick.files?.[0];
        if (!f) return;
        void h.onUploadDeliverableAttachment(d.id, f).then(ok => { pick.value = ''; if (ok) h.notify('ファイルを添付した'); });
      });
      strip.append(pick);
      dvList.append(strip);
    }
  }

  function renderTimeline(s: Store, card: Card) {
    const mine: TimelineEvent[] = s.timeline.filter(e => e.entityType === 'card' && e.entityId === keyOf(card));
    const shown = mine.slice(-10);
    const sig = shown.map(e => `${e.at}:${e.kind}:${e.actor ?? ''}`).join(',');
    if (sigs.tl === sig) return;
    sigs.tl = sig;
    tlList.textContent = '';
    if (!mine.length) tlList.append(el('div', 'd-empty', '履歴なし'));
    for (const e of shown.slice().reverse()) {
      const row = el('div', 'd-tl-row');
      row.append(el('span', 'tl-at', e.at.slice(5, 16).replace('T', ' ')), el('span', 'tl-kind', e.kind));
      if (e.actor) row.append(el('span', 'tl-actor', e.actor));
      tlList.append(row);
    }
  }

  return {
    get openKey() { return key; },
    open,
    close,
    render(s: Store, projects: ProjectRef[]) {
      store = s;
      if (!key) return;
      const card = s.cards[key];
      if (!card) { close(); return; }
      if (snapshot && snapshot.version !== card.version) {
        // Someone else edited it: adopt the new values only when the inputs are untouched,
        // otherwise the user's typing would be silently overwritten.
        const dirty = title.value !== snapshot.title || body.value !== (snapshot.body ?? '')
          || handover.value !== (snapshot.handover ?? '')
          || prio.value !== String(snapshot.priority) || owner.value !== (snapshot.owner ?? '')
          || due.value !== (snapshot.due ?? '') || blocked.value !== (snapshot.blockedReason ?? '')
          || sessionPick.value !== sessionLabel(snapshot, sessions);
        if (!dirty) {
          title.value = card.title;
          prio.value = String(card.priority);
          owner.value = card.owner ?? '';
          due.value = card.due ?? '';
          blocked.value = card.blockedReason ?? '';
          body.value = card.body ?? '';
          handover.value = card.handover ?? '';
          handover.dataset.saved = handover.value;
          sessionPick.value = sessionLabel(card, sessions);
        }
        snapshot = card;
        heading.textContent = `#${card.id} ${card.title}`;
      }
      paint(s, card);
      void projects;
    },
  };

  /** Everything below the input fields: criteria hint, edges, linked deliverables, history, move list. */
  function paint(s: Store, card: Card) {
    const actor = lastActorOf(card);
    actorLine.hidden = actor === null;
    actorLine.textContent = actor === null ? '' : `最終更新者: ${actor}`;

    const sid = card.sessionId ?? null;
    metaSession.textContent = sid ? sid.slice(0, 8) + '…' : 'なし';
    metaSession.title = sid ?? '';
    metaUpdated.textContent = dateText(card.updatedAt);
    metaMoved.textContent = dateText(card.movedAt);
    const commit = card.commit ?? null;
    metaCommit.textContent = commit ? commit.slice(0, 7) : 'なし';
    metaCommit.title = commit ?? '';

    const progress = acceptanceProgress(body.value);
    accHint.textContent = progress.total
      ? `受け入れ条件: ${progress.done}/${progress.total}${progress.done === progress.total ? ' ✓' : ''}`
      : '受け入れ条件: なし（- [ ] で追加できる）';

    renderDeps(s, card);
    renderDepsPicker(s, card);
    renderDeliverables(s, card);
    renderAttachments(s, card);
    renderTimeline(s, card);

    const prev = moveSel.value;
    moveSel.textContent = '';
    const ph = el('option', undefined, '→ 移動先');
    ph.value = '';
    moveSel.append(ph);
    for (const id of s.columnOrder) {
      if (id === card.columnId) continue;
      const o = el('option', undefined, s.columns[id]?.name ?? id);
      o.value = id;
      moveSel.append(o);
    }
    moveSel.value = prev && moveSel.querySelector(`option[value="${prev}"]`) ? prev : '';
  }
}

/** Re-exported for the app's dependency handlers: project-scoped card lookup. */
export type { Dependency };
