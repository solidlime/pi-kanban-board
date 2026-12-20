// One file per dialog: v1's lightbox (web/dash/_app.js:1248 showLb, keys at :1880-1882) rebuilt on
// the pair the server already serves — /file for the bytes, /view for the readable page.
// detail.ts imports this module; this module imports nothing from detail.ts (the cycle would be real).
import type { Attachment, Deliverable } from '../../src/shared/dto.js';
import { attachmentSrc, attachmentViewSrc, deliverableFileSrc, deliverableViewSrc } from './api.js';

export interface ViewerItem {
  /** The caption. */
  title: string;
  /** The basename the /view wrapper is chosen from; the extension is all a deliverable tells us. */
  name: string;
  /** Raw bytes: the <img>, the <video>, the download link. */
  fileSrc: string;
  /** The readable page: markdown, html, pdf. Opening a new tab goes here for html too: /file ships
   *  no CSP, so a bare text/html there would run on this origin. */
  viewSrc: string;
  /** Attachments are sniffed on upload, so their stored mime beats the name. */
  mime?: string;
}

export type ViewerKind = 'image' | 'video' | 'pdf' | 'markdown' | 'html' | 'other';

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
// m4v/ogv: the review thumbnails used to keep their own table and accepted what this one did not.
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i;
// sendFileView (src/api/routes.ts:634) renders text/* and application/json as a markdown article.
const DOC = /\.(md|markdown|txt|csv|json|log|ya?ml)$/i;

/** Same table as the server's EXT_MIME, in the same order (html before the generic text branch). */
export function kindOf(name: string, mime?: string): ViewerKind {
  // An attachment's mime arrives with its charset (`text/html; charset=utf-8`).
  const m = (mime ?? '').split(';')[0]?.trim() ?? '';
  if (m.startsWith('image/') || IMAGE.test(name)) return 'image';
  if (m.startsWith('video/') || VIDEO.test(name)) return 'video';
  if (m === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (m === 'text/html' || /\.html?$/i.test(name)) return 'html';
  if (m.startsWith('text/') || m === 'application/json' || DOC.test(name)) return 'markdown';
  return 'other';
}

/** 動画ポスターの候補時刻: 頭・0.3 秒・中央・末尾附近を重複除去して昇順に。dur 不明なら空。 */
export function posterCandidates(dur: number): number[] {
  if (!Number.isFinite(dur) || dur <= 0) return [];
  const raw = [dur * 0.1, 0.3, dur * 0.5, Math.min(dur * 0.9, dur - 0.05)];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const t of raw) {
    if (!Number.isFinite(t) || t < 0) continue;
    const r = Math.round(t * 1e6) / 1e6;
    if (!seen.has(r)) { seen.add(r); out.push(r); }
  }
  return out.sort((a, b) => a - b);
}

/** 画素の (r+g+b)/3 の平均（alpha は無視）。空なら 0。 */
export function meanLuma(data: ArrayLike<number>): number {
  const n = Math.floor(data.length / 4);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n * 4; i += 4) sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
  return sum / n;
}

/** Where "open in a new tab" goes: the sandboxed /view page for what it renders, the bytes otherwise. */
export function openHref(item: ViewerItem): string {
  const kind = kindOf(item.name, item.mime);
  return kind === 'markdown' || kind === 'html' || kind === 'pdf' ? item.viewSrc : item.fileSrc;
}

/** `ref` is a path on the server's disk; the extension is the only kind a deliverable carries. */
export function deliverableItems(list: readonly Deliverable[]): ViewerItem[] {
  return list.map(d => ({
    title: d.title,
    name: d.ref.split(/[\\/]/).pop() || d.ref,
    fileSrc: deliverableFileSrc(d.projectId, d.id),
    viewSrc: deliverableViewSrc(d.projectId, d.id),
  }));
}

export function attachmentItems(projectId: string, list: readonly Attachment[]): ViewerItem[] {
  return list.map(a => ({
    title: a.name, name: a.name, mime: a.mime,
    fileSrc: attachmentSrc(projectId, a.id),
    viewSrc: attachmentViewSrc(projectId, a.id),
  }));
}

export interface ViewerView {
  /** `index` is the position in `list`: ←/→ walk that list, not the whole board. */
  open(list: readonly ViewerItem[], index: number): void;
  close(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  n.className = cls;
  return n;
}

/**
 * The one box this kind gets. Nothing else stays in the DOM, so nothing else keeps loading.
 * `autoplay` is the viewer's habit (a click here means "show me"); the deliverable dialog's preview
 * passes false — a box that starts playing inside a form-sized modal is not what was asked for.
 */
export function mediaBox(item: ViewerItem, autoplay = true): HTMLElement {
  const kind = kindOf(item.name, item.mime);
  if (kind === 'image') {
    const img = el('img', 'v-img');
    img.src = item.fileSrc;
    img.alt = item.title;
    return img;
  }
  if (kind === 'video') {
    // /file answers Range, so a seek works without downloading the whole clip first.
    const vid = el('video', 'v-media');
    vid.controls = true;
    vid.autoplay = autoplay;
    vid.src = item.fileSrc;
    return vid;
  }
  if (kind === 'other') {
    // #62: 見せられない種別で空の大画面を出さない。名前・種別・2 つの導線だけの帯にする。
    const box = el('div', 'v-other');
    const name = el('div', 'v-other-name');
    name.textContent = item.name;
    const meta = el('div', 'v-other-meta');
    meta.textContent = 'プレビューできない形式（' + (item.mime ?? kind) + '）';
    box.append(name, meta);
    const acts = el('div', 'v-other-acts');
    const open = el('a', 'v-other-open');
    open.href = openHref(item);
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = '別タブで開く';
    const dl = el('a', 'v-other-dl');
    dl.href = item.fileSrc;
    dl.download = item.name;
    dl.textContent = 'ダウンロード';
    acts.append(open, dl);
    box.append(acts);
    return box;
  }
  const fr = el('iframe', 'v-frame');
  fr.src = item.viewSrc;
  // No allow-same-origin: an uploaded page must not reach this origin's cookie. The server sends
  // the same sandbox as a CSP header; this half keeps it true even for a doctored response.
  if (kind === 'html') fr.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
  // A pdf keeps none: its viewer does not paint inside a sandboxed frame (v1 #91).
  if (kind === 'markdown') fr.setAttribute('sandbox', '');
  return fr;
}

/** 止める: pause だけでは足りない（src を外して load し、復元は次に組み直す側でやる）。
 *  DOM から外しても、要素が生きている限り再生は続く（音だけ残る）。 */
export function stopMedia(root: ParentNode): void {
  for (const m of root.querySelectorAll<HTMLMediaElement>('video,audio')) {
    m.pause();
    m.removeAttribute('src');
    m.load();
  }
}

export function mountViewer(root: HTMLElement): ViewerView {
  const dlg = el('dialog', 'viewer');
  // The dialog itself takes focus when it holds no form control (an image has none), which is what
  // the keydown handler below needs to see every key.
  dlg.tabIndex = -1;

  const head = el('div', 'v-h');
  const cap = el('span', 'v-cap');
  const count = el('span', 'v-count');
  const closeBtn = el('button', 'ic');
  closeBtn.type = 'button';
  closeBtn.textContent = '×';
  closeBtn.title = '閉じる';
  // count carries margin-left:auto, so it is what pushes this link (and the ✕) to the right.
  // 閉じるボタンの隣にアイコンだけ置く（文字だとヘッダの幅を食う）。名前は title と aria-label に残す。
  const openLink = el('a', 'ic v-open');
  openLink.textContent = '↗';
  openLink.target = '_blank';
  openLink.rel = 'noopener noreferrer';
  openLink.title = '新しいタブで開く';
  openLink.setAttribute('aria-label', '新しいタブで開く');
  // 前/次: キーの ←/→ と同じ show() を呼ぶ。1 件のときはカウンタと同じく下ろす。
  const prevBtn = el('button', 'ic');
  prevBtn.type = 'button';
  prevBtn.textContent = '‹';
  prevBtn.title = '前の成果物';
  prevBtn.setAttribute('aria-label', '前の成果物');
  const nextBtn = el('button', 'ic');
  nextBtn.type = 'button';
  nextBtn.textContent = '›';
  nextBtn.title = '次の成果物';
  nextBtn.setAttribute('aria-label', '次の成果物');
  head.append(cap, prevBtn, count, nextBtn, openLink, closeBtn);
  const body = el('div', 'v-body');
  dlg.append(head, body);
  root.append(dlg);

  let list: readonly ViewerItem[] = [];
  let at = 0;

  function show(i: number) {
    if (!list.length) return;
    at = (i + list.length) % list.length;
    const item = list[at] as ViewerItem;
    // replaceChildren, not a hidden box: a hidden one keeps playing. The old element is stopped first
    // because a detached <video> still keeps playing if something holds it.
    stopMedia(body);
    body.replaceChildren(mediaBox(item));
    // 畳んだ帯のときだけ高さの予算を外す（画像・動画の見た目は変えない）。
    dlg.classList.toggle('compact', kindOf(item.name, item.mime) === 'other');
    cap.textContent = item.title;
    cap.title = item.title;
    count.textContent = list.length > 1 ? `${at + 1} / ${list.length}` : '';
    count.hidden = prevBtn.hidden = nextBtn.hidden = list.length <= 1;
    openLink.href = openHref(item);
  }

  function reset() {
    stopMedia(body);
    list = [];
    body.replaceChildren();
    cap.textContent = '';
    count.textContent = '';
    openLink.removeAttribute('href');
  }

  function close() {
    reset();
    if (dlg.open) dlg.close();
  }

  function open(items: readonly ViewerItem[], index: number) {
    if (!items.length) return;
    list = items;
    // プレビューが始まったら、後ろのモーダルの動画は止める（同時に 2 本鳴らさない）。
    for (const d of document.querySelectorAll('dialog[open]')) if (d !== dlg) stopMedia(d);
    show(index);
    if (!dlg.open) dlg.showModal();
    dlg.focus();
  }

  prevBtn.addEventListener('click', () => show(at - 1));
  nextBtn.addEventListener('click', () => show(at + 1));
  closeBtn.addEventListener('click', close);
  dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
  dlg.addEventListener('close', reset);
  // A click lands on the dialog element itself only for the backdrop (and its own padding).
  dlg.addEventListener('click', (ev) => { if (ev.target === dlg) close(); });
  dlg.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); show(at - 1); return; }
    if (ev.key === 'ArrowRight') { ev.preventDefault(); show(at + 1); return; }
    // keys.ts listens on document. A modal owns every key while it is up, as v1's lightbox did —
    // and keys.ts already skips a defaultPrevented event, so this needs no change on their side.
    ev.stopPropagation();
  });

  return { open, close };
}

let shared: ViewerView | null = null;
/** One viewer per document: the card dialog and the board both open the same one. */
export function sharedViewer(): ViewerView {
  if (shared === null) shared = mountViewer(document.body);
  return shared;
}
