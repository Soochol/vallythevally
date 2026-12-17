import type { SubErrorCode } from "../api/generated/SubErrorCode";

export type ShownRejection = Exclude<SubErrorCode, "kiwoom_unavailable">;

export interface RejectionContext {
  readonly publicMode: boolean;
  readonly feedClosed: boolean;
}

export function shownRejection(code: SubErrorCode | null, { publicMode, feedClosed }: RejectionContext): ShownRejection | null {
  if (code === null || code === "kiwoom_unavailable") return null;
  if (code === "realtime_limit" && (publicMode || feedClosed)) return null;
  return code;
}
