import type { RequestKind } from "../../api/requests";
import { REQUEST_KINDS } from "./requestView";

export const ERROR_REPORT_LABEL = "오류 신고";

export interface ComposeState {
  readonly composeKind: RequestKind;
}

export const ERROR_REPORT_STATE: ComposeState = { composeKind: "bug" };

export function composeKindOf(state: unknown): RequestKind | null {
  if (typeof state !== "object" || state === null || !("composeKind" in state)) return null;
  const asked = state.composeKind;
  return REQUEST_KINDS.find(({ id }) => id === asked)?.id ?? null;
}
