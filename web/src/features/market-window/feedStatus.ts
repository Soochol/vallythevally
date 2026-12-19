import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import { usePublicMode } from "../../api/serverMode";
import { type ShownRejection, shownRejection } from "../../feed/shownRejection";

export type FeedSubject = "호가" | "체결" | "프로그램";

const SUBJECT_PARTICLE: Readonly<Record<FeedSubject, { readonly ga: string; readonly reul: string }>> = {
  호가: { ga: "호가가", reul: "호가를" },
  체결: { ga: "체결이", reul: "체결을" },
  프로그램: { ga: "프로그램이", reul: "프로그램을" },
};

export function feedRejectionText(code: ShownRejection, subject: FeedSubject = "호가"): string {
  const particle = SUBJECT_PARTICLE[subject];
  switch (code) {
    case "realtime_limit":
      return `실시간 종목 수를 넘어 ${particle.ga} 갱신되지 않습니다`;
    case "unknown_symbol":
      return "알 수 없는 종목입니다";
    case "bad_request":
      return `${particle.reul} 구독하지 못했습니다`;
  }
}

export function useShownRejection(code: SubErrorCode | null, feedClosed: boolean): ShownRejection | null {
  const publicMode = usePublicMode();
  return shownRejection(code, { publicMode, feedClosed });
}
