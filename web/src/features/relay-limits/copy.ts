import type { RelayLimitReason } from "../../stores/relayLimits";

export const RELAY_SYMBOL_LIMIT = 200;
export const RELAY_CANDIDATE_COUNT = 760;
export const RELAY_BATCH_SECONDS = 0.1;
export const RELAY_BOOK_DEPTH = 10;

export const RELAY_CHIP_TEXT = `실시간 · 상위 종목 ${RELAY_SYMBOL_LIMIT}까지 · ${RELAY_BATCH_SECONDS}초 묶음`;
export const RELAY_EXPLANATION_LINES: readonly string[] = [
  `실시간은 거래대금 상위 약 ${RELAY_CANDIDATE_COUNT}종목(매일 바뀝니다) 가운데 ${RELAY_SYMBOL_LIMIT}종목까지입니다.`,
  `${RELAY_BATCH_SECONDS}초씩 묶어 보내며 호가는 ${RELAY_BOOK_DEPTH}단계까지 보입니다.`,
  "그 밖의 종목은 처음 받은 값만 보여 줍니다.",
];
export const RELAY_REGISTER_PROMPT = "증권사 키를 등록하면 모든 종목을 실시간으로 볼 수 있습니다";
export const RELAY_REGISTER_ACTION = "키 등록";

export const NOT_REALTIME_TEXT = "실시간 아님";
export const NO_REALTIME_SEAT_TEXT = "실시간 자리 없음";
export const NO_REALTIME_SEAT_LINE = "실시간 자리 없음 · 처음 받은 값만 보입니다";
export const COMBINED_BOOK_ONLY_TEXT = "통합 호가만 실시간입니다";
export const RELAY_DOWN_TEXT = "실시간 연결이 잠시 멈췄습니다. 마지막 값을 보이고 있습니다";

const REASON_TEXT: Readonly<Record<RelayLimitReason, string>> = {
  not_collected: "오늘 실시간 대상 종목이 아닙니다",
  over_quota: `실시간은 ${RELAY_SYMBOL_LIMIT}종목까지입니다`,
};

export const notRealtimeLine = (reason: RelayLimitReason | null): string =>
  reason === null
    ? `${NOT_REALTIME_TEXT} · 처음 받은 값만 보입니다`
    : `${NOT_REALTIME_TEXT} · ${REASON_TEXT[reason]} · 처음 받은 값만 보입니다`;
