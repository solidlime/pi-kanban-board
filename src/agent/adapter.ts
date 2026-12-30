// W3F: the v1 external agent contract (`kanban` / `deliverable` tools, `/kanban`) on the
// v2 stack. pi-facing wiring (schemas, registration order, events) lives in
// extensions/kanban-v2.ts; everything here is DB + text, so it is testable without a pi
// host. Composites are always (projectId, id): no call below resolves a bare id.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { PORT_DEFAULT } from "../shared/constants.js";
import type { Card, ColumnDef, Deliverable } from "../shared/dto.js";
import { DomainError } from "../shared/errors.js";
import type { Db } from "../persistence/db.js";
import { closeDb, one, run } from "../persistence/db.js";
import { detectState, initHomeIfNeeded, kanbanHome, openHomeDatabase, readToken, type HomeState } from "../persistence/init.js";
import { schemaVersion } from "../persistence/migrations.js";
import {
  createAttachment, createCard, createDeliverable, createProject, deleteCard, deleteDeliverable, digestInput,
  getCard, getDeliverable, getLoop, getProject, getProjectBySlug, listCards, listColumns, listDeliverables, listTimelineSince, listProjects, maxTimelineSeq, moveCard, peekNextId,
  saveLoop, updateCard, updateDeliverable, type UpdateCardPatch,
} from "../persistence/repos.js";
import type { RunningServer } from "../api/start.js";
import { probeSession, wakeCardSession, wakingEnabled } from "./driver.js";
import { resolvePiWebUrl } from "./session-lock.js";
import { columnsByOrd } from "../core/project.js";
import { sortCards } from "../core/card.js";
import { assertBlockedReason, assertHandover, assertLabels, assertPriority, assertTitle, invalid, TITLE_MAX } from "../core/validation.js";
import { parseQuickAdd } from "../core/quickadd.js";
import { MAX_ATTACHMENT_BYTES, safeAttachmentName } from "../core/attachment.js";
import { startLoop } from "../core/loop.js";
import { buildDigest, parseSince } from "../core/digest.js";
import { storeBlob } from "../media.js";
import { isVerdict, type Verdict } from "../core/verdict.js";
import { reactionFromEvent, renderReactionLines, type ReactionItem } from "../core/reactions.js";
import { latestDeliverables } from "../core/deliverable-versions.js";

export type Scope = "project" | "global";

export interface Env {
  cwd: string;
  actor?: string;
  /** The host's own session id: a card added from a pi session links back to it. */
  sessionId?: string;
  /** Test seam: never probe a live pi-web from a test. */
  fetch?: typeof globalThis.fetch;
}

export interface KanbanArgs {
  action: string;
  scope?: Scope;
  text?: string;
  id?: number;
  col?: string;
  nextFireAt?: string;
  blocked?: string | boolean;
  project?: string;
  session?: string;
  commit?: string;
  labels?: string | string[];
  image?: string;
  priority?: number;
  handover?: string;
}

export interface DeliverableArgs {
  action: string;
  scope?: Scope;
  project?: string;
  id?: number;
  text?: string;
  title?: string;
  ref?: string;
  image?: string;
  cardId?: number;
  archived?: boolean;
  verdict?: Verdict | "";
  comment?: string;
  limit?: number;
}

export interface Result {
  ok: boolean;
  text: string;
  details: { scope: Scope; cards?: unknown[]; nextId?: number; url?: string; deliverables?: unknown[]; digest?: { done: number; deliverables: number; commits: number } };
}

// ---------------------------------------------------------------- runtime (db + server)

export interface Runtime {
  home: string;
  state: HomeState;
  /** null when the home is not a v2 home: every write refuses, meta/selftest still answer. */
  db: Db | null;
  url: string;
  server: RunningServer | null;
  token: string | null;
}

let runtime: Promise<Runtime> | null = null;

/** The v2 home. `KANBAN_HOME` exists so a test can point the adapter at a temp home. */
function homeOf(): string {
  const override = (process.env.KANBAN_HOME ?? "").trim();
  return override === "" ? kanbanHome() : override;
}

/** Start the dashboard+DB once per process; other sessions in this process reuse it. */
export function kanbanRuntime(): Promise<Runtime> {
  runtime ??= openRuntime();
  return runtime;
}

/** Release the server and DB. The next kanbanRuntime() starts a fresh one. */
export async function closeRuntime(): Promise<void> {
  const pending = runtime;
  runtime = null;
  if (!pending) return;
  const rt = await pending.catch(() => null);
  if (!rt) return;
  try { await rt.server?.close(); } catch { /* already gone */ }
  if (rt.db) {
    try { closeDb(rt.db); } catch { /* closed with the server */ }
  }
}


/** One GET; false on any failure (not up yet, wrong port, hung). */
async function alive(url: string, ms: number): Promise<boolean> {
  try {
    return (await fetch(`${url}api/meta`, { signal: AbortSignal.timeout(ms) })).ok;
  } catch {
    return false;
  }
}

/**
 * The server runs as its own process: same port, its own supervisor, and a loop that keeps
 * ticking when no session is open. The parent PID is handed over so it dies with us instead
 * of lingering — `detached` is deliberately not used.
 */
async function ensureServer(url: string): Promise<void> {
  if (await alive(url, 800)) return;
  const entry = resolve(import.meta.dirname, "../api/serve.ts");
  const child = spawn(process.execPath, [entry], {
    stdio: "ignore", windowsHide: true,
    env: { ...process.env, KANBAN_PARENT_PID: String(process.pid) },
  });
  child.unref();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await alive(url, 400)) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  console.warn(`kanban: no server answering on ${url} — the board will not update`);
}

async function openRuntime(): Promise<Runtime> {
  const home = homeOf();
  // startServer used to do this; the server is a separate process now, so the adapter owns it.
  try { initHomeIfNeeded(home); } catch { /* serve.ts logs the same failure */ }
  const url = `http://${process.env.KANBAN_HOST ?? "127.0.0.1"}:${Number(process.env.KANBAN_PORT ?? PORT_DEFAULT)}/`;
  await ensureServer(url);
  const state = detectState(home);
  return {
    home, state,
    db: state.initialized ? openHomeDatabase(home).db : null,
    url, server: null, token: readToken(home),
  };
}

/** One line for /kanban: the URL that sets the auth cookie. Null when there is no token. */
export function tokenUrl(rt: Runtime): string | null {
  const token = rt.token ?? readToken(rt.home);
  if (!token) return null;
  return `${rt.url.replace(/\/+$/, "")}/?token=${token}`;
}

async function dbOf(): Promise<{ rt: Runtime; db: Db }> {
  const rt = await kanbanRuntime();
  if (rt.db) return { rt, db: rt.db };
  // init can run in another terminal after this process started, so re-detect while null.
  const state = detectState(rt.home);
  if (state.initialized) {
    rt.state = state;
    rt.db = openHomeDatabase(rt.home).db;
    return { rt, db: rt.db };
  }
  throw new DomainError("INTERNAL",
    `kanban home ${rt.home} is not initialized (${state.status}); boot initializes a home that needs ` +
    `it, so this only happens when the server was started with init:false — run the v2 init first`);
}

// ---------------------------------------------------------------- project resolution

/** Lowercase a directory name into a v2 slug; "" when nothing legal survives. */
export function normalizeSlug(raw: string): string {
  return String(raw)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64);
}

/**
 * The board key for a working directory: the git root's basename. Two sessions in the same
 * repo share one board. shortcut: two different roots with the same basename collapse into
 * one board; upgrade when the db can hold a path->slug map.
 */
export function projectSlugOf(cwd: string): string {
  let root = cwd;
  try {
    const top = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000,
    }).trim();
    if (top !== "") root = top;
  } catch {
    // not a repo (or no git): the cwd itself is the scope
  }
  return normalizeSlug(basename(root)) || "inbox";
}

/** `project` wins when given; otherwise the cwd. Never a leading-match against other slugs. */
function boardSlug(args: { project?: string }, env: Env): string {
  const explicit = (args.project ?? "").trim();
  if (explicit !== "") {
    const slug = normalizeSlug(explicit);
    if (slug === "") throw invalid(`project is not a usable slug: ${explicit}`);
    return slug;
  }
  return projectSlugOf(env.cwd);
}

// ---------------------------------------------------------------- field normalization

function labelsOf(v: string | string[] | undefined): string[] | undefined {
  if (v === undefined) return undefined;
  if (Array.isArray(v)) return assertLabels(v);
  const parts = v.split(",").map((s) => s.trim()).filter((s) => s !== "");
  return assertLabels(parts);
}

function commitOf(v: string | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const s = v.trim().toLowerCase();
  if (s === "") return null;
  if (!/^[0-9a-f]{7,40}$/.test(s)) throw invalid(`commit must be 7-40 hex characters: ${v}`);
  return s;
}

function sessionOf(v: string | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const s = v.trim();
  if (s === "") return null;
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(s)) throw invalid(`session may only contain A-Za-z0-9._:@- (max 128): ${v}`);
  return s;
}

/**
 * `self` names the host's own session, so an agent can take a card it did not add or drop.
 * undefined = leave the card's session alone; null = clear it; "self" without a host id is a
 * failure, not a silent null ("I meant my session" answered with `unlinked` is the worst answer).
 */
function resolveSession(spec: string | undefined, env: Env): { ok: true; value: string | null | undefined } | { ok: false; text: string } {
  if (spec === undefined) return { ok: true, value: undefined };
  if (spec.trim() === "self") {
    const own = env.sessionId?.trim();
    if (!own) return { ok: false, text: "session: self needs the host's session id (none in this context)" };
    // A host id that sessionOf would reject is a bad answer, not a crash: this function
    // answers failures, so it must not throw the one time it is asked about an id we did
    // not invent.
    if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(own)) return { ok: false, text: `session: self - the host's session id is not a usable tag: ${own}` };
    return { ok: true, value: own };
  }
  return { ok: true, value: sessionOf(spec) };
}

/**
 * Taking a card from another session is a quiet steal unless that owner is asked first. Only a
 * positive `busy` refuses; a probe that cannot answer adopts and says so (same asymmetry as the
 * wake probe: refusing on unknown leaves the card where nobody can take it). No override, no
 * probe — the normal edit must not cost a request.
 */
async function claimGuard(env: Env, card: Card, own: string): Promise<{ ok: true; note: string } | { ok: false; text: string }> {
  const oldId = card.sessionId ?? null;
  if (oldId === null || oldId === own) return { ok: true, note: "" };
  const probe = await probeSession(await resolvePiWebUrl(undefined, env.fetch ?? fetch), oldId, env.fetch ?? fetch);
  if (probe === "busy") return { ok: false, text: `card #${card.id} is in ${oldId}'s turn; claim it only when it is idle` };
  return { ok: true, note: probe === "unknown" ? " (owner could not be probed; claimed anyway)" : "" };
}

function blockedOf(v: string | boolean | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "boolean") return v ? "blocked" : null;
  return assertBlockedReason(v);
}

/**
 * v1's `nextFireAt` (ISO 8601, or +90m/+3h/+1d) drove the doing-loop. v2 has no fire-at
 * clock, so it is kept as the card's `due` DATE — the one scheduling field v2 has. A time
 * component is dropped on purpose (due is a date, so "today" means the same to every reader).
 */
export function dueOf(v: string | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const raw = v.trim();
  if (raw === "") return null;
  const rel = /^\+(\d+)([mhd])$/.exec(raw);
  const at = rel
    ? new Date(Date.now() + Number(rel[1]) * (rel[2] === "m" ? 60_000 : rel[2] === "h" ? 3_600_000 : 86_400_000))
    : new Date(raw);
  if (Number.isNaN(at.getTime())) throw invalid(`nextFireAt must be ISO 8601 or +Nm/+Nh/+Nd: ${v}`);
  return at.toISOString().slice(0, 10);
}

/** A long card text keeps every character: the tail moves to `body`, the head to the title. */
function titleAndBody(text: string): { title: string; body: string } {
  const trimmed = text.trim();
  if (trimmed.length <= TITLE_MAX) return { title: assertTitle(trimmed), body: "" };
  return { title: trimmed.slice(0, TITLE_MAX).trimEnd(), body: trimmed };
}

/** `col` accepts a column id, or a kind ("todo") meaning that kind's leftmost column. */
function resolveColumn(db: Db, projectId: string, col: string): ColumnDef {
  const columns = listColumns(db, projectId);
  const direct = columns.find((c) => c.id === col);
  if (direct) return direct;
  const byKind = columnsByOrd(columns).find((c) => c.kind === col);
  if (byKind) return byKind;
  throw invalid(`no column "${col}" in ${projectId} (have: ${columns.map((c) => c.id).join(", ") || "none"})`);
}

function firstTodoColumn(db: Db, projectId: string): ColumnDef {
  const ordered = columnsByOrd(listColumns(db, projectId));
  const col = ordered.find((c) => c.kind === "todo") ?? ordered[0];
  if (!col) throw new DomainError("NOT_FOUND", `project ${projectId} has no columns`);
  return col;
}

// ---------------------------------------------------------------- rendering

const CARD_TEXT_MAX = 80;

function clip(text: string, max = CARD_TEXT_MAX): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

/**
 * One line, and never able to close the `<kanban>` frame early: control characters become
 * spaces and angle brackets are escaped, so a card title cannot forge a line or a tag.
 */
function inlineText(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim();
}

/** `#12 buy milk [bug] p5` — one card, one line. */
function cardLine(card: Card): string {
  const bits = [`#${card.id}`, clip(inlineText(card.title ?? card.body ?? ""))];
  if (card.labels && card.labels.length > 0) bits.push(`[${card.labels.map(inlineText).join(",")}]`);
  if (card.blockedReason) bits.push("🚫");
  if (card.priority) bits.push(`p${card.priority}`);
  if (card.due) bits.push(`due:${card.due}`);
  return bits.join(" ");
}

/** Newest move first: a done column is context, so the last thing finished beats high priority. */
function newestFirst(cards: readonly Card[]): Card[] {
  return [...cards].sort((a, b) => b.movedAt.localeCompare(a.movedAt));
}

function renderBoard(projectId: string, columns: ColumnDef[], cards: Card[]): string {
  const counts = columns
    .map((c) => `${c.name} ${cards.filter((k) => k.columnId === c.id).length}`)
    .join(" / ");
  const out = [`[project ${projectId}] ${counts}`];
  for (const col of columnsByOrd(columns)) {
    const list = sortCards(cards.filter((c) => c.columnId === col.id));
    if (col.kind === "done") {
      // DONE is rounded to the newest few: a long board must not grow the listing without bound.
      out.push(list.length === 0 ? `${col.name} (計0件)` : `${col.name} (計${list.length}件) ${newestFirst(list).slice(0, 5).map(cardLine).join(" / ")}`);
    } else {
      out.push(`${col.name}${list.length === 0 ? "(none)" : ` ${list.map(cardLine).join(" / ")}`}`);
    }
  }
  return out.join("\n");
}

function renderGlobal(byProject: { projectId: string; cards: Card[] }[]): string {
  const total = byProject.reduce((n, p) => n + p.cards.length, 0);
  const lines = byProject
    .filter((p) => p.cards.length > 0)
    .map((p) => `${p.projectId}: ${sortCards(p.cards).map((c) => `${p.projectId}/${cardLine(c)}`).join(" / ")}`);
  return [`[global] ${total} card(s) in ${byProject.length} project(s)`, ...lines].join("\n");
}

function deliverableLine(d: Deliverable, prefix = ""): string {
  const bits = [`#${prefix}${d.id}`, clip(d.title)];
  if (d.kind && d.kind !== "note") bits.push(`(${d.kind})`);
  if (d.ref) bits.push(`ref:${d.ref}`);
  if (d.cardId !== null && d.cardId !== undefined) bits.push(`card:#${d.cardId}`);
  if (isVerdict(d.meta?.verdict)) bits.push(`verdict:${d.meta.verdict}`);
  if (d.meta?.archived === true) bits.push("arch");
  // 反応のコメントは一覧から読めるようにする（注入のクリップの続きもここで見える）。
  const comment = typeof d.meta?.userComment === "string" ? d.meta.userComment.replace(/\r?\n/g, " ").trim() : "";
  if (comment !== "") bits.push(`comment:「${clip(comment, 60)}」`);
  return bits.join(" ");
}

// ---------------------------------------------------------------- per-turn injection

const INJECT_MAX = 2000;
const COMMENT_MAX = 10;
const INJECT_DONE = 3;

/**
 * 反応の既読水位を seq まで進める。呼ぶのは deliverable ツール実行時だけ（注入配信では進めない）。
 */
function markReactionsSeen(db: Db, slug: string, seq: number): void {
  run(db, "INSERT INTO kv_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", `kanban.reactionSeen.${slug}`, String(seq));
}

/**
 * 最新版成果物の現在コメント（非空・未アーカイブ）を最大 10 件・id 昇順の 1 行にまとめる。
 * 超過分は 1 行で件数を告げる。1 件も無ければ空配列。
 */
function latestCommentLines(cards: readonly Card[], deliverables: readonly Deliverable[]): string[] {
  const rows = latestDeliverables(cards, deliverables)
    .filter((d) => d.meta?.archived !== true && String(d.meta?.userComment ?? "").trim() !== "")
    .sort((a, b) => a.id - b.id);
  if (rows.length === 0) return [];
  const parts = rows.slice(0, COMMENT_MAX).map((d) => {
    const title = clip(inlineText(d.title), 24);
    const comment = clip(inlineText(String(d.meta?.userComment)), 60);
    return `#${d.id}「${title}」:「${comment}」`;
  });
  const out = ["成果物コメント: " + parts.join(" / ")];
  if (rows.length > COMMENT_MAX) out.push("ほか" + (rows.length - COMMENT_MAX) + "件は deliverable list で確認");
  return out;
}

/**
 * Rebuild the injection from this cwd's project board and return it, so a host that cannot
 * await can hold onto it (the extension keeps one per session).
 * Deliberately the project board only: global counts are not actionable. Empty -> null.
 */
export async function refreshInjection(cwd: string, firstTurn = true): Promise<string | null> {
  try {
    const { rt, db } = await dbOf();
    const slug = projectSlugOf(cwd);
    if (!getProjectBySlug(db, slug)) return null;
    const seenKey = `kanban.reactionSeen.${slug}`;
    const seenRow = one<{ v: string }>(db, "SELECT v FROM kv_meta WHERE k = ?", seenKey);
    const maxSeq = maxTimelineSeq(db, slug);
    let reactionLines: string[] = [];
    if (seenRow === undefined) {
      // 初回は既存イベントを既読にして何も出さない（溢れ防止）。
      markReactionsSeen(db, slug, maxSeq);
    } else {
      const parsed = Number.parseInt(seenRow.v, 10);
      const seen = Number.isFinite(parsed) ? parsed : 0;
      const events = listTimelineSince(db, slug, seen);
      const reactions = events.map(reactionFromEvent).filter((r): r is ReactionItem => r !== null);
      if (reactions.length > 0) {
        const rows = listDeliverables(db, slug);
        const titles = new Map(rows.map((d) => [d.id, d.title]));
        const live = new Set(rows.map((d) => d.id));
        // 反応より後に actor!=ui のイベントがある成果物は処理中/対応済みとして出さない。
        const handledSeq = new Map<number, number>();
        for (const ev of events) {
          if (ev.actor === "ui" || ev.entityType !== "deliverable") continue;
          const id = Number(ev.entityId.slice(ev.entityId.lastIndexOf("#") + 1));
          if (Number.isInteger(id)) handledSeq.set(id, ev.seq ?? 0);
        }
        const unread = reactions.filter(
          (r) => live.has(r.deliverableId) && !((handledSeq.get(r.deliverableId) ?? 0) > r.seq),
        );
        if (unread.length > 0) reactionLines = renderReactionLines(unread, (id) => titles.get(id) ?? "");
      }
    }
    const columns = listColumns(db, slug);
    const cards = listCards(db, slug);
    const commentLines = latestCommentLines(cards, listDeliverables(db, slug));
    return renderInjection(rt, slug, columns, cards, reactionLines, firstTurn, commentLines);
  } catch {
    // not initialized / unreadable: no injection beats a wrong one
    return null;
  }
}

export function renderInjection(rt: Runtime, projectId: string, columns: ColumnDef[], cards: Card[], reactionLines: readonly string[] = [], firstTurn = true, commentLines: readonly string[] = []): string | null {
  if (cards.length === 0) return null;
  const ordered = columnsByOrd(columns);
  const counts = ordered.map((c) => `${inlineText(c.name)} ${cards.filter((k) => k.columnId === c.id).length}`).join(" / ");
  // ボードは XML 風の 1 タグに包む: データの始まりと終わりがモデルに見える。
  const lines = [counts];
  for (const col of ordered) {
    const list = sortCards(cards.filter((c) => c.columnId === col.id));
    if (col.kind === "done") {
      // 中身は初回だけ: 終わらせたカードは自分が一番知っている。2回目以降は件数のみ。
      if (firstTurn && list.length > 0) {
        lines.push(`${inlineText(col.name).toUpperCase()} 最新: ${newestFirst(list).slice(0, INJECT_DONE).map(cardLine).join(" / ")}`);
      }
      continue;
    }
    if (list.length === 0) continue;
    lines.push(`${inlineText(col.name).toUpperCase()} ${list.map(cardLine).join(" / ")}`);
  }
  // The board alone does not say what to do with it: one static rule line, kept to a few words.
  // 読まれ方と GUI の開き方はセッションの初回だけ。二回目以降は同じことを繰り返さない。
  if (firstTurn) {
    lines.push("WORK: track your work as cards (add → doing → done).");
    // One line for both facts: every LLM request carries it, so the wording stays short.
    // The token value never enters the prompt (it would be replayed to the model as text).
    lines.push(`GUI: ${rt.url} (token link: /kanban url).`);
  }
  // コメント行は WORK/GUI の後（</kanban> の直前）: 予算超過の lines.pop() で最初に落ちる。
  for (const line of commentLines) lines.push(line);
  const open = `<kanban project="${inlineText(projectId)}">`;
  // 反応行はブロックの外: ボードのデータと、それへの指示を混ぜない。
  const build = (body: readonly string[]): string => [open, ...body, "</kanban>", ...reactionLines].join("\n");
  let text = build(lines);
  // 上限は切ってもタグを閉じる: 行ごと落とし、1 行だけで超えるときだけ文字で切る。
  while (text.length > INJECT_MAX && lines.length > 1) {
    lines.pop();
    text = build(lines);
  }
  if (text.length > INJECT_MAX) {
    const last = lines.length - 1;
    const chars = Array.from(lines[last] ?? "");
    const over = text.length - INJECT_MAX;
    lines[last] = `${chars.slice(0, Math.max(0, chars.length - over - 1)).join("")}…`;
    text = build(lines);
  }
  return text;
}

/**
 * Copy one local file into the media store. Only the allowlisted kinds pass (sniffAttachment),
 * so an agent cannot park arbitrary bytes under our origin. Paths are resolved against the cwd.
 */
function attachFile(home: string, path: string): { ok: true; blobName: string; mime: string; size: number } | { ok: false; text: string } {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    return { ok: false, text: `cannot read ${path}: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (bytes.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, text: `${path} is larger than ${MAX_ATTACHMENT_BYTES} bytes` };
  }
  const stored = storeBlob(home, bytes, path);
  if (!stored) return { ok: false, text: `${path} is not an image, pdf, media, zip or plain-text file` };
  return { ok: true, ...stored };
}

// ---------------------------------------------------------------- kanban tool

const WRITE_ACTIONS = ["add", "move", "remove", "edit", "img", "ref"] as const;

const fail = (scope: Scope, text: string, extra: Partial<Result["details"]> = {}): Result => ({
  ok: false, text, details: { scope, cards: [], ...extra },
});

export async function executeKanban(args: KanbanArgs, env: Env): Promise<Result> {
  const scope: Scope = args.scope ?? "project";
  const actor = env.actor ?? "agent";
  const action = args.action;

  // These three are board-independent, and must answer even when the home is not initialized.
  if (action === "check") return selfTest();
  if (action === "url") {
    const rt = await kanbanRuntime();
    const url = tokenUrl(rt);
    return {
      ok: url !== null,
      text: url ?? `no token file at ${rt.home}/token: run the v2 init (backup + --confirm) first`,
      details: { scope, cards: [], ...(url === null ? {} : { url }) },
    };
  }
  const { db, rt } = await dbOf();

  // resume starts the doing-loop. Nothing here wakes a model: each tick moves the board's next
  // TODO into DOING (per-session bucket 1, board-wide maxParallel default 5), so `check` reports where it stands.
  if (action === "resume") {
    const target = args.project ?? (scope === "global" ? null : undefined);
    const projectId = target === null ? null : (target ?? boardSlug(args, env));
    if (projectId === null) {
      return { ok: false, text: "resume needs project=<slug>: a loop belongs to one board", details: { scope, cards: [] } };
    }
    if (!getProjectBySlug(db, projectId)) createProject(db, { slug: projectId, name: projectId }, actor);
    const loop = saveLoop(db, startLoop(getLoop(db, projectId), new Date().toISOString()), actor, "loop.resumed");
    return {
      ok: true,
      text: `loop running for ${projectId} (ticks ${loop.ticks})\n` +
        "each tick moves the next TODO into DOING (per-session bucket 1, board-wide maxParallel default 5) on POST /api/loop/tick; it does not wake a model",
      details: { scope: projectId === null ? "global" : "project", cards: listCards(db, projectId) },
    };
  }

  if (scope === "global") {
    if ((WRITE_ACTIONS as readonly string[]).includes(action)) {
      return fail(scope, `global board is read-only; pass scope=project${(args.project ?? "") === "" ? " (and project=<slug> when the cwd is not the board you mean)" : ""}`);
    }
    const byProject = listProjects(db).map((p) => ({ projectId: p.projectId, cards: listCards(db, p.projectId) }));
    return { ok: true, text: renderGlobal(byProject), details: { scope, cards: byProject.flatMap((p) => p.cards) } };
  }

  const projectId = boardSlug(args, env);
  let project = getProjectBySlug(db, projectId);
  if (!project) {
    if (!(WRITE_ACTIONS as readonly string[]).includes(action)) {
      return {
        ok: true,
        text: renderBoard(projectId, [], []),
        details: { scope, cards: [], nextId: 1 },
      };
    }
    // First write into this repo creates its board (with the default columns), like v1 did.
    project = createProject(db, { slug: projectId, name: projectId }, actor);
  }

  const details = (cards: Card[], proj = projectId): Result["details"] => ({ scope, cards, nextId: peekNextId(db, proj, "card") });

  switch (action) {
    case "add": {
      const text = (args.text ?? "").trim();
      if (text === "") return fail(scope, "add requires a non-empty text");
      // The board comes from `project` (or the cwd), never from the text: a card body often
      // starts with an issue number (`#158 の修正…`), and v1's retarget-then-create put that card
      // on a phantom board named 158. `!N` and `due:` still parse — neither can start a sentence.
      const qa = parseQuickAdd(text, { project: false });
      if (!qa.ok) return fail(scope, qa.error);
      const column = args.col === undefined ? firstTodoColumn(db, projectId) : resolveColumn(db, projectId, args.col);
      const { title, body } = titleAndBody(qa.value.title);
      const own = resolveSession(args.session, env);
      if (!own.ok) return fail(scope, own.text);
      const card = createCard(db, {
        projectId,
        columnId: column.id,
        title,
        body,
        handover: args.handover === undefined ? undefined : assertHandover(args.handover),
        priority: args.priority === undefined ? 0 : assertPriority(args.priority),
        labels: labelsOf(args.labels),
        sessionId: own.value ?? env.sessionId ?? null,
        commit: commitOf(args.commit) ?? null,
        blockedReason: blockedOf(args.blocked) ?? null,
        estimate: qa.value.estimate,
        due: qa.value.due ?? dueOf(args.nextFireAt) ?? null,
      }, actor);
      return { ok: true, text: `added #${card.id} to ${column.id} (project ${projectId})`, details: details(listCards(db, projectId), projectId) };
    }
    case "move": {
      const id = requireId(scope, args, "move");
      if (id === null) return fail(scope, "move requires id");
      if (args.col === undefined || args.col === "") return fail(scope, "move requires col (todo | doing | done | <column id>)");
      const column = resolveColumn(db, projectId, args.col);
      const card = moveCard(db, projectId, id, column.id, { actor });
      // `/kanban move <id> doing` is the same request a drop is: run it. Not awaited — a
      // pi-web wake takes seconds and the command must answer now; the supervisor retries.
      // KANBAN_LOOP_MS=0 means this board never starts a session, not even here.
      if (column.kind === "doing" && wakingEnabled()) {
        const project = getProject(db, projectId);
        if (project) void wakeCardSession(db, project, card).catch(() => { /* retried next tick */ });
      }
      return { ok: true, text: `moved #${card.id} to ${column.id} (project ${projectId})`, details: details(listCards(db, projectId)) };
    }
    case "remove": {
      const id = requireId(scope, args, "remove");
      if (id === null) return fail(scope, "remove requires id");
      deleteCard(db, projectId, id, { actor });
      return { ok: true, text: `removed #${id} (project ${projectId})`, details: details(listCards(db, projectId)) };
    }
    case "edit": {
      const id = requireId(scope, args, "edit");
      if (id === null) return fail(scope, "edit requires id");
      const patch: UpdateCardPatch = {};
      let claimNote = "";
      if (args.text !== undefined) {
        const text = args.text.trim();
        if (text === "") return fail(scope, "edit requires a non-empty text (omit text to change only the other fields)");
        const { title, body } = titleAndBody(text);
        patch.title = title;
        patch.body = body;
      }
      if (args.priority !== undefined) patch.priority = assertPriority(args.priority);
      const labels = labelsOf(args.labels);
      if (labels !== undefined) patch.labels = labels;
      const resolved = resolveSession(args.session, env);
      if (!resolved.ok) return fail(scope, resolved.text);
      const session = resolved.value;
      if (session !== undefined) {
        // Only a steal is worth a request: no owner or no card is claimGuard's call, not ours.
        const cur = getCard(db, projectId, id);
        const mine = session === null || cur === null || cur.sessionId === null;
        const guard = mine ? { ok: true as const, note: "" } : await claimGuard(env, cur, session);
        if (!guard.ok) return fail(scope, guard.text);
        patch.sessionId = session;
        claimNote = guard.note;
      }
      const commit = commitOf(args.commit);
      if (commit !== undefined) patch.commit = commit;
      const blocked = blockedOf(args.blocked);
      if (blocked !== undefined) patch.blockedReason = blocked;
      const due = dueOf(args.nextFireAt);
      if (due !== undefined) patch.due = due;
      if (args.handover !== undefined) patch.handover = assertHandover(args.handover);
      if (Object.keys(patch).length === 0) return fail(scope, "edit requires at least one of text, priority, labels, handover, session, commit, blocked, nextFireAt");
      const card = updateCard(db, projectId, id, patch, { actor });
      return { ok: true, text: `edited #${card.id} (${Object.keys(patch).join(", ")})${claimNote} (project ${projectId})`, details: details(listCards(db, projectId)) };
    }
    case "img": {
      const id = requireId(scope, args, "img");
      if (id === null) return fail(scope, "img requires id");
      const path = (args.image ?? "").trim();
      if (path === "") return fail(scope, "img requires image (a local file path)");
      const stored = attachFile(rt.home, resolve(env.cwd, path));
      if (!stored.ok) return fail(scope, stored.text);
      if (!listCards(db, projectId).some((c) => c.id === id)) return fail(scope, `card #${id} not found in ${projectId}`);
      const att = createAttachment(db, projectId, {
        cardId: id, deliverableId: null, name: safeAttachmentName(basename(path), stored.blobName),
        mime: stored.mime, size: stored.size,
      }, stored.blobName);
      return { ok: true, text: `attached #${att.id} to card #${id} (${stored.mime}, ${stored.size} bytes) (project ${projectId})`, details: details(listCards(db, projectId)) };
    }
    case "ref": {
      const id = requireId(scope, args, "ref");
      if (id === null) return fail(scope, "ref requires id");
      const path = (args.image ?? "").trim();
      if (path === "") return fail(scope, "ref requires image (a local file path)");
      const card = updateCard(db, projectId, id, { ref: path }, { actor });
      return { ok: true, text: `referenced ${path} on card #${card.id} (project ${projectId})`, details: details(listCards(db, projectId)) };
    }
    default: {
      return { ok: true, text: renderBoard(projectId, listColumns(db, projectId), listCards(db, projectId)), details: details(listCards(db, projectId)) };
    }
  }
}

function requireId(scope: Scope, args: { id?: number }, action: string): number | null {
  if (args.id === undefined) return null;
  if (!Number.isInteger(args.id) || args.id < 1) throw invalid(`${action} id must be an integer >= 1: ${String(args.id)}`);
  void scope;
  return args.id;
}

// ---------------------------------------------------------------- deliverable tool

/** A deliverable ref is served by the kanban server, not this process: it must land in the db
 *  absolute, and point at a file that exists — serving a missing file is a silent failure.
 *  Relative input is resolved against the session's cwd, same as img. */
function refAbsolutized(env: Env, raw: string): { ok: true; path: string } | { ok: false; text: string } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, path: "" };
  const abs = resolve(env.cwd, trimmed);
  // existsSync is true for a directory too, and the server serves isFile() paths only.
  // `~` is deliberately not expanded — resolve() would treat it as a literal name.
  let isFile = false;
  try { isFile = statSync(abs).isFile(); } catch { /* missing paths land here */ }
  if (!isFile) return { ok: false, text: `ref is not an existing file: ${abs} (~ is not expanded)` };
  return { ok: true, path: abs };
}

/**
 * 反応の既読は成功した呼び出しだけで進める（失敗・未知 action では未読を保つ）。
 */
export async function executeDeliverable(args: DeliverableArgs, env: Env): Promise<Result> {
  const res = await runDeliverable(args, env);
  if (res.ok) {
    try {
      const { db } = await dbOf();
      const slug = projectSlugOf(env.cwd);
      markReactionsSeen(db, slug, maxTimelineSeq(db, slug));
    } catch {
      // no DB / unreadable home: nothing to mark
    }
  }
  return res;
}

async function runDeliverable(args: DeliverableArgs, env: Env): Promise<Result> {
  const scope: Scope = args.scope ?? "project";
  const actor = env.actor ?? "agent";
  const { db, rt } = await dbOf();

  if (scope === "global") {
    if (args.action !== "list") return { ok: false, text: "global board is read-only; pass scope=project", details: { scope, deliverables: [] } };
    // ids repeat per board, so a global listing names the board with every id.
    const rows = listProjects(db).flatMap((p) => listDeliverables(db, p.projectId).map((d) => ({ projectId: p.projectId, d })));
    return {
      ok: true,
      text: rows.length === 0 ? "[global] no deliverables" : rows.map((r) => `${r.projectId}/${deliverableLine(r.d)}`).join("\n"),
      details: { scope, deliverables: rows.map((r) => r.d) },
    };
  }

  const projectId = boardSlug(args, env);
  const listed = (): Result["details"] => ({ scope, deliverables: listDeliverables(db, projectId) });

  if (args.action === "list") {
    const limit = args.limit === undefined ? 10 : args.limit;
    if (!Number.isInteger(limit) || limit < 0) {
      return { ok: false, text: "limit must be a non-negative integer (0 = all)", details: listed() };
    }
    const all = [...listDeliverables(db, projectId)].sort((a, b) => b.id - a.id);
    if (all.length === 0) return { ok: true, text: `[project ${projectId}] no deliverables`, details: listed() };
    const archived = (d: Deliverable) => d.meta?.archived === true;
    const verdictOf = (d: Deliverable) => (isVerdict(d.meta?.verdict) ? d.meta.verdict : null);
    const isLiveAbort = (d: Deliverable) => !archived(d) && verdictOf(d) === "abort";
    if (limit === 0) {
      const rows = all.filter((d) => !isLiveAbort(d));
      return {
        ok: true,
        text: [`[project ${projectId}] ${all.length} deliverables（全件）`, ...rows.map((d) => deliverableLine(d))].join("\n"),
        details: listed(),
      };
    }
    const pending: Deliverable[] = [];
    const retake: Deliverable[] = [];
    const spin: Deliverable[] = [];
    const finalWait: Deliverable[] = [];
    let pass = 0;
    let archivedCount = 0;
    for (const d of all) {
      if (archived(d)) { archivedCount += 1; continue; }
      const v = verdictOf(d);
      if (v === "abort") continue;
      if (v === null) pending.push(d);
      else if (v === "retake") retake.push(d);
      else if (v === "spin") spin.push(d);
      else if (v === "final") finalWait.push(d);
      else pass += 1;
    }
    const header = `[project ${projectId}] ${all.length} deliverables（判定待ち ${pending.length} / 要修正 ${retake.length} / 別カード ${spin.length} / アーカイブ待ち ${finalWait.length} / 通過 ${pass} / アーカイブ済み ${archivedCount}）`;
    const sections: string[] = [];
    if (pending.length > 0) {
      sections.push([`判定待ち ${pending.length}件（全件）:`, ...pending.map((d) => deliverableLine(d))].join("\n"));
    }
    if (retake.length > 0) {
      const cut = retake.length > limit;
      const shown = cut ? retake.slice(0, limit) : retake;
      sections.push([
        `要修正 ${retake.length}件（${cut ? `新しい${limit}件` : "全件"}）:`,
        ...shown.map((d) => deliverableLine(d)),
        ...(cut ? [`（他に${retake.length - shown.length}件）`] : []),
      ].join("\n"));
    }
    if (spin.length > 0) {
      const cut = spin.length > limit;
      const shown = cut ? spin.slice(0, limit) : spin;
      sections.push([
        `別カード ${spin.length}件（${cut ? `新しい${limit}件` : "全件"}）:`,
        ...shown.map((d) => deliverableLine(d)),
        ...(cut ? [`（他に${spin.length - shown.length}件）`] : []),
      ].join("\n"));
    }
    if (finalWait.length > 0) {
      const shown = finalWait.slice(0, limit);
      sections.push([
        `アーカイブ待ち ${finalWait.length}件（新しい${limit}件）:`,
        ...shown.map((d) => deliverableLine(d)),
        ...(finalWait.length > shown.length ? [`（他に${finalWait.length - shown.length}件）`] : []),
      ].join("\n"));
    }
    return {
      ok: true,
      text: [header, ...sections, "（全件は limit:0）"].join("\n\n"),
      details: listed(),
    };
  }
  if (!getProjectBySlug(db, projectId)) createProject(db, { slug: projectId, name: projectId }, actor);

  const text = (args.text ?? args.title ?? "").trim();
  const cardIdArg = (raw: number): number | string => {
    if (!Number.isInteger(raw) || raw < 1) return "cardId must be an integer >= 1 (0 cannot detach)";
    return getCard(db, projectId, raw) ? raw : `card #${raw} not found in ${projectId}`;
  };
  if (args.verdict !== undefined && args.verdict !== "" && !isVerdict(args.verdict)) {
    return { ok: false, text: "verdict must be pass, retake, final, spin, abort or empty string", details: listed() };
  }
  const setMeta = (base: Record<string, unknown>): Record<string, unknown> => {
    const m = { ...base };
    if (args.archived !== undefined) m.archived = args.archived;
    if (args.verdict !== undefined) { if (args.verdict === "") delete m.verdict; else m.verdict = args.verdict; }
    if (args.comment !== undefined) { if (args.comment === "") delete m.comment; else m.comment = args.comment; }
    return m;
  };
  const metaTouched = args.archived !== undefined || args.verdict !== undefined || args.comment !== undefined;

  switch (args.action) {
    case "add": {
      if (text === "") return { ok: false, text: "add requires a non-empty text", details: listed() };
      if (args.cardId === undefined) return { ok: false, text: "add requires cardId (same board)", details: listed() };
      const cardId = cardIdArg(args.cardId);
      if (typeof cardId === "string") return { ok: false, text: cardId, details: listed() };
      // A ref is served by the kanban server, another process with no idea of this session's cwd —
      // so it must be stored absolute. Relative means "relative to env.cwd", like img.
      const ref = refAbsolutized(env, args.ref ?? args.image ?? "");
      if (!ref.ok) return { ok: false, text: ref.text, details: listed() };
      const d = createDeliverable(db, {
        projectId, title: text, ref: ref.path, cardId,
        meta: metaTouched ? setMeta({}) : undefined,
      }, actor);
      return { ok: true, text: `added deliverable #${d.id} (project ${projectId})`, details: listed() };
    }
    case "edit": {
      if (args.id === undefined) return { ok: false, text: "edit requires id", details: listed() };
      const cardId = args.cardId === undefined ? undefined : cardIdArg(args.cardId);
      if (typeof cardId === "string") return { ok: false, text: cardId, details: listed() };
      if (text === "" && args.archived === undefined && cardId === undefined && !metaTouched) {
        return { ok: false, text: "edit requires a non-empty text", details: listed() };
      }
      const cur = getDeliverable(db, projectId, args.id);
      if (!cur) return { ok: false, text: `no deliverable with id ${args.id} in ${projectId}`, details: listed() };
      const patch: { title?: string; cardId?: number; meta?: Record<string, unknown> } = {};
      if (text !== "") patch.title = text;
      if (cardId !== undefined) patch.cardId = cardId;
      if (metaTouched) patch.meta = setMeta(cur.meta ?? {});
      const d = updateDeliverable(db, projectId, args.id, patch, actor);
      return { ok: true, text: `edited deliverable #${d.id} (project ${projectId})`, details: listed() };
    }
    case "remove": {
      if (args.id === undefined) return { ok: false, text: "remove requires id", details: listed() };
      deleteDeliverable(db, projectId, args.id, actor);
      return { ok: true, text: `removed deliverable #${args.id} (project ${projectId})`, details: listed() };
    }
    case "ref": {
      if (args.id === undefined) return { ok: false, text: "ref requires id", details: listed() };
      const path = (args.ref ?? args.image ?? "").trim();
      if (path === "") return { ok: false, text: "ref requires ref (a local file path)", details: listed() };
      const ref = refAbsolutized(env, path);
      if (!ref.ok) return { ok: false, text: ref.text, details: listed() };
      const d = updateDeliverable(db, projectId, args.id, { ref: ref.path }, actor);
      return { ok: true, text: `referenced ${ref.path} on deliverable #${d.id} (project ${projectId})`, details: listed() };
    }
    case "img": {
      if (args.id === undefined) return { ok: false, text: "img requires id", details: listed() };
      const path = (args.image ?? args.ref ?? "").trim();
      if (path === "") return { ok: false, text: "img requires image (a local file path)", details: listed() };
      const stored = attachFile(rt.home, resolve(env.cwd, path));
      if (!stored.ok) return { ok: false, text: stored.text, details: listed() };
      if (!listDeliverables(db, projectId).some((d) => d.id === args.id)) {
        return { ok: false, text: `deliverable #${args.id} not found in ${projectId}`, details: listed() };
      }
      const att = createAttachment(db, projectId, {
        cardId: null, deliverableId: args.id, name: safeAttachmentName(basename(path), stored.blobName),
        mime: stored.mime, size: stored.size,
      }, stored.blobName);
      const d = updateDeliverable(db, projectId, args.id, { kind: "image" }, actor);
      return { ok: true, text: `attached image #${att.id} to deliverable #${d.id} (project ${projectId})`, details: listed() };
    }
    default: {
      const rows = [...listDeliverables(db, projectId)].sort((a, b) => b.id - a.id);
      return { ok: true, text: rows.length === 0 ? `[project ${projectId}] no deliverables` : rows.map((d) => deliverableLine(d)).join("\n"), details: listed() };
    }
  }
}

/** `/kanban digest [--since 7d]`: the same Markdown the HTTP route serves. */
export async function executeDigest(args: { project?: string; since?: string }, env: Env): Promise<Result> {
  const { db } = await dbOf();
  const projectId = boardSlug(args, env);
  const until = new Date().toISOString();
  const since = parseSince(args.since, new Date(until));
  const input = digestInput(db, projectId, { since, until });
  if (!input) {
    return fail("project", `no board ${projectId}: pass project=<slug> to name another one`);
  }
  const digest = buildDigest(input);
  return { ok: true, text: digest.markdown, details: { scope: "project", cards: listCards(db, projectId), digest: digest.counts } };
}

// ---------------------------------------------------------------- self test

export async function selfTest(): Promise<Result> {
  const rt = await kanbanRuntime();
  let dbOk = false;
  let dbError: string | null = null;
  let version = 0;
  let projects = 0;
  let cards = 0;
  let deliverables = 0;
  if (rt.db) {
    try {
      one(rt.db, "SELECT 1 AS x");
      dbOk = true;
      version = schemaVersion(rt.db);
      projects = one<{ n: number }>(rt.db, "SELECT COUNT(*) AS n FROM project")?.n ?? 0;
      cards = one<{ n: number }>(rt.db, "SELECT COUNT(*) AS n FROM card")?.n ?? 0;
      deliverables = one<{ n: number }>(rt.db, "SELECT COUNT(*) AS n FROM deliverable")?.n ?? 0;
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err);
    }
  } else {
    dbError = `kanban home is not initialized (${rt.state.status})`;
  }
  const report = {
    ok: dbOk && rt.state.initialized,
    server: rt.server ? "in-process" : "external process",
    url: rt.url,
    home: { path: rt.home, status: rt.state.status, initialized: rt.state.initialized },
    schemaVersion: version,
    counts: { projects, cards, deliverables },
    db: { ok: dbOk, error: dbError },
  };
  return { ok: report.ok, text: JSON.stringify(report, null, 2), details: { scope: "project", cards: [] } };
}
