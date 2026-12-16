// #99: kanban 注入に出す「成果物へのユーザーの反応」の抽出と描画（純関数）。
// 反応 = actor==='ui' の deliverable.updated で payload.changes に verdict / comment の変化があるもの。
import type { TimelineEvent } from "../shared/events.js";
import { isVerdict, type Verdict } from "./verdict.js";

export interface ReactionItem {
  seq: number;
  deliverableId: number;
  verdict?: [Verdict | null, Verdict | null];
  comment?: string;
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
  const payload = ev.payload as { id?: unknown; changes?: { verdict?: unknown; comment?: unknown } } | null;
  if (!payload || typeof payload !== "object") return null;
  const changes = payload.changes;
  if (!changes || typeof changes !== "object") return null;

  let verdict: [Verdict | null, Verdict | null] | undefined;
  if (Array.isArray(changes.verdict) && changes.verdict.length === 2) {
    const from = toVerdict(changes.verdict[0]);
    const to = toVerdict(changes.verdict[1]);
    if (from !== to) verdict = [from, to];
  }
  const comment = typeof changes.comment === "string" ? changes.comment : undefined;
  if (verdict === undefined && comment === undefined) return null;

  const rawId = typeof payload.id === "number" ? payload.id : Number(ev.entityId.slice(ev.entityId.lastIndexOf("#") + 1));
  if (!Number.isInteger(rawId)) return null;
  return { seq: ev.seq ?? 0, deliverableId: rawId, ...(verdict ? { verdict } : {}), ...(comment !== undefined ? { comment } : {}) };
}

function clipComment(comment: string): string {
  const chars = Array.from(comment.replace(/\r?\n/g, " "));
  return chars.length > 40 ? `${chars.slice(0, 40).join("")}…` : chars.join("");
}

/** 反応ヘッダー + 最大3行（古い順）+ 超過行。未読0なら空配列。 */
export function renderReactionLines(reactions: readonly ReactionItem[], titleOf: (id: number) => string): string[] {
  if (reactions.length === 0) return [];
  const out = [`⚠ 成果物へのユーザーの反応（未読${reactions.length}）— 作業の前に必ず確認し、対応すること:`];
  for (const r of reactions.slice(0, 3)) {
    const title = titleOf(r.deliverableId);
    const head = `#${r.deliverableId}${title === "" ? "" : `「${title}」`}`;
    const parts: string[] = [];
    if (r.verdict) parts.push(`判定: ${verdictLabel(r.verdict[0])} → ${verdictLabel(r.verdict[1])}`);
    if (r.comment !== undefined) parts.push(`コメント: 「${clipComment(r.comment)}」`);
    out.push(`- ${head}${title === "" ? " " : ""}${parts.join(" / ")}`);
  }
  if (reactions.length > 3) out.push(`ほか${reactions.length - 3}件（GUIで確認）`);
  return out;
}
