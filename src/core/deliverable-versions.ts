// 注入の「成果物コメント」行に出す最新版の判定（純関数）。
// 版グループは web/src/render.ts の groupKey と同じ規則（ref の basename 優先・拡張子/括弧/版トークン除去）。
// 簡略化: web の previewFor（カード未紐付けの title 推定一致）や実在カード照合まではしない。
// 実際の「結果の表示」に使うのはこの簡略版。
import type { Card, Deliverable } from "../shared/dto.js";

function refName(ref: string): string {
  return (ref ?? "").trim().split(/[\\/]/).filter(Boolean).pop() ?? "";
}

function groupKey(d: Deliverable): string {
  const base = refName(d.ref) || d.title;
  const flat = base.replace(/\.[^.]+$/, "").replace(/[(（].*$/, "").toLowerCase().replace(/\s+/g, " ").trim();
  let key = flat;
  for (let prev = ""; prev !== key;) {
    prev = key;
    key = key.replace(/(?:^|[_\-.\s])(?:version|ver|v|r)\d+$/, "").trim();
  }
  return key || flat || base;
}

/** 各グループの最新（id 最大）を 1 件ずつ返す。 */
export function latestDeliverables(_cards: readonly Card[], deliverables: readonly Deliverable[]): Deliverable[] {
  const latest = new Map<string, Deliverable>();
  for (const d of deliverables) {
    const key = d.cardId != null ? `card:${d.cardId}` : `orphan:${groupKey(d)}`;
    const cur = latest.get(key);
    if (cur === undefined || d.id > cur.id) latest.set(key, d);
  }
  return [...latest.values()];
}

