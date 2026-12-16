/**
 * 判定（verdict）の保存値。表示語は web/src/store.ts の VERDICTS ——
 * pass=通過 / retake=要修正 / final=確定 / spin=別カード / abort=中止。
 */
export const VERDICTS = ["pass", "retake", "final", "spin", "abort"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** 廃止した旧値。'hold' は旧「保留」で、確定（完成・最終）とは意味が違うので後継が無い。 */
const DROPPED_VERDICTS = ["hold"] as const;

export const isVerdict = (v: unknown): v is Verdict => (VERDICTS as readonly unknown[]).includes(v);
export const isDroppedVerdict = (v: unknown): boolean => (DROPPED_VERDICTS as readonly unknown[]).includes(v);

/**
 * meta.verdict の正規化。読むときも書くときもここを通す: 4 語と null（解除）だけを残し、
 * 旧値・未知の値は未判定として落とす。DB の行は書き換えない（読み替えはここ 1 箇所）。
 */
export function normalizeVerdictMeta(meta: Record<string, unknown>): Record<string, unknown> {
  if (meta && "verdict" in meta && meta.verdict !== null && !isVerdict(meta.verdict)) delete meta.verdict;
  return meta;
}

/** カードのラベルから判定を読む。優先順位は VERDICTS の並び（pass > retake > final > spin > abort）。 */
export function verdictOfLabels(labels: readonly string[] | null | undefined): Verdict | null {
  return VERDICTS.find(v => labels?.includes(v)) ?? null;
}

/** 成果物の meta.verdict を読む。isVerdict な値だけ（null・未設定・未知は未判定）。 */
export function metaVerdict(meta: Record<string, unknown> | undefined): Verdict | null {
  const v = meta?.verdict;
  return isVerdict(v) ? v : null;
}

/** ラベルから既存の verdict を全部外し、next があれば末尾に足す（他のラベルの順序は保つ）。 */
export function replaceLabelsVerdict(labels: readonly string[], next: Verdict | null): string[] {
  const out = labels.filter(l => !isVerdict(l));
  if (next !== null) out.push(next);
  return out;
}

/** meta のコピーを返し、verdict を next に合わせる（null は verdict キーを削除）。他キーは保持。 */
export function withMetaVerdict(meta: Record<string, unknown>, next: Verdict | null): Record<string, unknown> {
  const out = { ...meta };
  if (next === null) delete out.verdict;
  else out.verdict = next;
  return out;
}

/**
 * 中止(abort) の自動アーカイブ。判定が変わっていなければ meta をそのまま返す
 * （中止中に手で戻した archived=false を再強制しない）。変わったときだけ新しい meta を返す。
 */
export function applyAbortArchive(
  prev: Verdict | null, next: Verdict | null, meta: Record<string, unknown>
): Record<string, unknown> {
  if (prev === next) return meta;
  if (next === "abort") return { ...meta, archived: true };
  if (prev === "abort" && meta.archived === true) return { ...meta, archived: false };
  return meta;
}
