import type { RelayLimitReason } from "../../stores/relayLimits";

export const RELAY_CANDIDATE_COUNT = 760;
export const RELAY_BATCH_SECONDS = 0.1;
export const RELAY_BOOK_DEPTH = 10;

export const relayChipText = (limit: number): string => `실시간 ${limit}종목까지`;
export const relayExplanationLines = (limit: number): readonly string[] => [
  `실시간은 거래대금 상위 약 ${RELAY_CANDIDATE_COUNT}종목(매일 바뀝니다) 가운데 ${limit}종목까지입니다.`,
  `${RELAY_BATCH_SECONDS}초씩 묶어 보내며 호가는 ${RELAY_BOOK_DEPTH}단계까지 보입니다.`,
  "그 밖의 종목은 처음 받은 값만 보여 줍니다.",
];
export const RELAY_REGISTER_PROMPT = "증권사 키를 등록하면 모든 종목을 실시간으로 볼 수 있습니다";
export const RELAY_REGISTER_ACTION = "키 등록";

export const NOT_REALTIME_TEXT = "실시간 아님";

function reasonText(reason: RelayLimitReason, limit: number | null): string {
  switch (reason) {
    case "not_collected":
      return "오늘 실시간 대상 종목이 아닙니다";
    case "over_quota":
      return limit === null ? "실시간 종목 수를 넘었습니다" : `실시간은 ${limit}종목까지입니다`;
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

export const notRealtimeLine = (reason: RelayLimitReason | null, limit: number | null): string =>
  reason === null
    ? `${NOT_REALTIME_TEXT} · 처음 받은 값만 보입니다`
    : `${NOT_REALTIME_TEXT} · ${reasonText(reason, limit)} · 처음 받은 값만 보입니다`;
export const RELAY_LIMITED_LABEL = "실시간이 아닌 종목";
