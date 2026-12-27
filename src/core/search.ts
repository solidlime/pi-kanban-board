// Board search across cards and deliverables. Pure and case-insensitive.
// `#12` is an id lookup (card or deliverable); anything else is a substring match.
import type { Attachment, Card, ColumnDef, Deliverable, SearchHit } from "../shared/dto.js";
import { sortCards } from "./card.js";
import { verdictLabel } from "./reactions.js";
import { metaVerdict, verdictOfLabels } from "./verdict.js";

export interface SearchInput {
  projectId: string;
  columns: readonly ColumnDef[];
  cards: readonly Card[];
  deliverables?: readonly Deliverable[];
  attachments?: readonly Attachment[];
  q: string;
  limit?: number;
}

const SNIPPET_PAD = 40;

function snippetOf(haystack: string, needle: string): string {
  const at = haystack.toLowerCase().indexOf(needle);
  if (at < 0) return "";
  const from = Math.max(0, at - SNIPPET_PAD);
  const to = Math.min(haystack.length, at + needle.length + SNIPPET_PAD);
  return `${from > 0 ? "…" : ""}${haystack.slice(from, to).trim()}${to < haystack.length ? "…" : ""}`;
}

function idQuery(q: string): number | null {
  const m = /^#?(\d{1,9})$/.exec(q);
  return m ? Number(m[1]) : null;
}

export const SEARCH_LIMIT_MAX = 200;
export const SEARCH_LIMIT_DEFAULT = 50;

/** One limit for the whole answer: a cross-board search slices once, after merging. */
export function clampSearchLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return SEARCH_LIMIT_DEFAULT;
  return Math.max(1, Math.min(SEARCH_LIMIT_MAX, Math.trunc(raw)));
}

export interface ScoredHit { hit: SearchHit; score: number }

/**
 * Score: 0 exact id, 1 title/name hit, 2 haystack hit. Cards match id, title, body, owner,
 * labels, sessionId, commit, verdict text and attachment names; deliverables match id, title,
 * ref, kind, meta.userComment, verdict text, the linked card's title (when the card still
 * exists) and attachment names; a verdict matches its Japanese label (cards) or code + label
 * (deliverables). Ties break on project, then id.
 * The column of a card is carried so the UI can show where the hit lives.
 * Unsliced on purpose: a caller searching several boards merges the scores first.
 */
export function searchBoardScored(input: SearchInput): ScoredHit[] {
  const q = input.q.trim();
  if (q === "") return [];
  const needle = q.toLowerCase();
  const id = idQuery(q);
  const scored: ScoredHit[] = [];

  for (const card of sortCards(input.cards)) {
    const title = card.title ?? "";
    const body = card.body ?? "";
    const owner = card.owner ?? "";
    const labels = (card.labels ?? []).join(" ");
    const cv = verdictOfLabels(card.labels);
    const verdict = cv === null ? "" : verdictLabel(cv);
    const attNames = (input.attachments ?? []).filter(a => a.cardId === card.id).map(a => a.name);
    const haystack = [title, body, owner, labels, card.sessionId ?? "", card.commit ?? "", verdict, ...attNames]
      .filter(s => s !== "").join("\n");
    let score: number | null = null;
    if (id !== null && card.id === id) score = 0;
    else if (title.toLowerCase().includes(needle)) score = 1;
    else if (haystack.toLowerCase().includes(needle)) score = 2;
    if (score === null) continue;
    const closed = card.closedAt !== null && card.closedAt !== undefined;
    scored.push({
      score,
      hit: {
        projectId: input.projectId, type: "card", id: card.id, title, columnId: card.columnId, closed,
        snippet: score === 1 ? title : snippetOf(haystack, needle),
      },
    });
  }

  for (const d of input.deliverables ?? []) {
    const title = d.title ?? "";
    const ref = d.ref ?? "";
    const kind = d.kind;
    const comment = typeof d.meta?.userComment === "string" ? d.meta.userComment : "";
    const dv = metaVerdict(d.meta);
    // Code and label, same pair the review tab matches (meta.verdict is not part of the haystack).
    const verdict = dv === null ? "" : `${dv} ${verdictLabel(dv)}`;
    const attNames = (input.attachments ?? []).filter(a => a.deliverableId === d.id).map(a => a.name);
    const card = d.cardId ? input.cards.find(c => c.id === d.cardId) : undefined;
    const haystack = [title, ref, kind, comment, verdict, card?.title ?? "", ...attNames]
      .filter(s => s !== "").join("\n");
    let score: number | null = null;
    if (id !== null && d.id === id) score = 0;
    else if (title.toLowerCase().includes(needle)) score = 1;
    else if (haystack.toLowerCase().includes(needle)) score = 2;
    if (score === null) continue;
    scored.push({
      score,
      hit: {
        projectId: input.projectId, type: "deliverable", id: d.id, title,
        cardId: d.cardId ?? null, snippet: score === 1 ? ref || title : snippetOf(haystack, needle),
      },
    });
  }

  return scored.sort(compareScored);
}

/** The one ordering rule: score, then board, then id (deliverables after cards on a tie). */
export function compareScored(a: ScoredHit, b: ScoredHit): number {
  return a.score - b.score
    || a.hit.projectId.localeCompare(b.hit.projectId)
    || a.hit.id - b.hit.id
    || a.hit.type.localeCompare(b.hit.type);
}

export function searchBoard(input: SearchInput): SearchHit[] {
  return searchBoardScored(input)
    .slice(0, clampSearchLimit(input.limit))
    .map(s => s.hit);
}
