// #99: kanban 注入に出す「成果物へのユーザーの反応」の抽出と描画（純関数）。
// 反応 = actor==='ui' の deliverable.updated で payload.changes に verdict の変化があるもの。
// コメントは反応に載せない（注入では最新版成果物の現在コメント行として別に出す）。
import type { TimelineEvent } from "../shared/events.js";
import { isVerdict, type Verdict } from "./verdict.js";

export interface ReactionItem {
  seq: number;
  deliverableId: number;
  verdict?: [Verdict | null, Verdict | null];
}

const VERDICT_LABEL: Record<Verdict, string> = {
  pass: "通過",
  retake: "要修正",
  final: "確定",
  spin: "別カード",
  abort: "中止",
};

export function verdictLabel(v: Verdict | null): string {
  return v === null ? "未判定" : VERDICT_LABEL[v];
}

function toVerdict(v: unknown): Verdict | null {
  return isVerdict(v) ? v : null;
}

/** TimelineEvent 1 件から反応を読む。反応でなければ null。 */
export function reactionFromEvent(ev: TimelineEvent): ReactionItem | null {
  if (ev.kind !== "deliverable.updated" || ev.actor !== "ui") return null;
  const payload = ev.payload as { id?: unknown; changes?: { verdict?: unknown } } | null;
  if (!payload || typeof payload !== "object") return null;
  const changes = payload.changes;
  if (!changes || typeof changes !== "object") return null;

  if (!Array.isArray(changes.verdict) || changes.verdict.length !== 2) return null;
  const from = toVerdict(changes.verdict[0]);
  const to = toVerdict(changes.verdict[1]);
  if (from === to) return null;

  const rawId = typeof payload.id === "number" ? payload.id : Number(ev.entityId.slice(ev.entityId.lastIndexOf("#") + 1));
  if (!Number.isInteger(rawId)) return null;
  return { seq: ev.seq ?? 0, deliverableId: rawId, verdict: [from, to] };
}

const TITLE_MAX = 24;
const REACTION_MAX = 10;

function clipText(text: string, max: number): string {
  const chars = Array.from(text.replace(/\r?\n/g, " "));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

/**
 * 同じ成果物への複数反応は 1 行に畳む: 判定は最初の from → 最後の to。
 * 畳んで差し引きゼロ（判定が元に戻った）なら判定は出さない。
 */
export function mergeReactions(reactions: readonly ReactionItem[]): ReactionItem[] {
  const by = new Map<number, { seq: number; deliverableId: number; from: Verdict | null; to: Verdict | null }>();
  for (const r of reactions) {
    if (r.verdict === undefined) continue;
    const cur = by.get(r.deliverableId);
    if (cur === undefined) {
      by.set(r.deliverableId, { seq: r.seq, deliverableId: r.deliverableId, from: r.verdict[0], to: r.verdict[1] });
      continue;
    }
    cur.seq = Math.max(cur.seq, r.seq);
    cur.to = r.verdict[1];
  }
  const out: ReactionItem[] = [];
  for (const m of by.values()) {
    if (m.from !== m.to) out.push({ seq: m.seq, deliverableId: m.deliverableId, verdict: [m.from, m.to] });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

/** 反応ヘッダー + 最大10行（古い順）+ 超過行。未読0なら空配列。 */
export function renderReactionLines(reactions: readonly ReactionItem[], titleOf: (id: number) => string): string[] {
  const merged = mergeReactions(reactions);
  if (merged.length === 0) return [];
  const out = [`⚠ 成果物へのユーザーの反応（未読${merged.length}）— 返信前に必ず確認、要修正・中止は直して報告:`];
  for (const r of merged.slice(0, REACTION_MAX)) {
    const title = clipText(titleOf(r.deliverableId), TITLE_MAX);
    const head = `#${r.deliverableId}${title === "" ? "" : `「${title}」`}`;
    const parts: string[] = [];
    if (r.verdict) {
      const [from, to] = r.verdict;
      parts.push(from === null ? `判定: ${verdictLabel(to)}` : `判定: ${verdictLabel(from)} → ${verdictLabel(to)}`);
    }
    out.push(`- ${head}${title === "" ? " " : ""}${parts.join(" / ")}`);
  }
  if (merged.length > REACTION_MAX) out.push(`ほか${merged.length - REACTION_MAX}件は deliverable list で確認`);
  return out;
}

