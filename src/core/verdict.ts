/**
 * 判定（verdict）の保存値。表示語は web/src/store.ts の VERDICTS ——
 * pass=通過 / retake=要修正 / final=確定 / abort=中止。
 */
export const VERDICTS = ["pass", "retake", "final", "abort"] as const;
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
