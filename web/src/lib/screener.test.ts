import { expect, test } from "vitest";
import type { BarField } from "../api/generated/BarField";
import type { Screen } from "../api/generated/Screen";
import type { ScreenPeriod } from "../api/generated/ScreenPeriod";
import type { ScreenerRow } from "../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../api/generated/ScreenerStatus";
import {
  conditionNeededBars,
  conditionSentence,
  dayLabel,
  DEFAULT_SORT,
  EMPTY_REFETCH_STATUS,
  excludedInOrder,
  firstMinutePeriod,
  hasMinuteConditions,
  isBarCondition,
  isBarKind,
  isMinutePeriod,
  marketsInOrder,
  matchedDateText,
  MINUTE_PERIODS,
  MINUTE_REGULAR_BARS_PER_DAY,
  MINUTE_RETENTION,
  minutePeriodBadge,
  msUntilStatusTurns,
  nextMinuteConfirm,
  nextSort,
  PHASE_LABEL,
  runBlock,
  screenPeriod,
  showsUpdateBand,
  sortRows,
  todayConfirmed,
  updateBandKind,
  type UpdateBandKind,
  updateRetry,
} from "./screener";

const newHigh = (period: ScreenPeriod, field: BarField, n: number, m: number) => ({ kind: "new_high", period, recentBars: m, field, n }) as const;
const screenOf = (conditions: Screen["conditions"]): Screen => ({ id: "s", name: "s", markets: [], exclude: [], conditions });
const marketCap = { kind: "market_cap", min: 300_000_000_000, max: null } as const;

test("조건 문장은 그 줄의 봉 주기 단위와 M이 1인지에 따라 바뀐다", () => {
  expect(conditionSentence(newHigh("D", "high", 200, 5))).toBe("일봉 최근 5일 이내 고가가 200일 신고가인 봉이 있다");
  expect(conditionSentence(newHigh("D", "volume", 60, 1))).toBe("일봉 최근 1일 이내 거래량이 60일 신고거래량인 봉이 있다");
  expect(conditionSentence(newHigh("W", "close", 52, 1))).toBe("주봉 최근 1주 이내 종가가 52주 신고가인 봉이 있다");
  expect(conditionSentence(newHigh("M", "low", 12, 3))).toBe("월봉 최근 3개월 이내 저가가 12개월 신고가인 봉이 있다");
  expect(conditionSentence(newHigh("W", "volume", 104, 8))).toBe("주봉 최근 8주 이내 거래량이 104주 신고거래량인 봉이 있다");
  expect(conditionSentence(newHigh("D", "open", 1200, 20))).toBe("일봉 최근 20일 이내 시가가 1,200일 신고가인 봉이 있다");
  expect(conditionSentence(newHigh("D", "traded_value", 250, 1))).toBe("일봉 최근 1일 이내 거래대금이 250일 신고거래대금인 봉이 있다");
});

test("스펙의 문장 예는 그대로 나온다", () => {
  expect(conditionSentence({ kind: "value_range", period: "D", recentBars: 1, field: "traded_value", min: 10_000_000_000, max: null })).toBe("일봉 최근 1일 이내 거래대금이 100억 원 이상인 봉이 있다");
  expect(conditionSentence({ kind: "change", period: "D", recentBars: 1, back: 20, minPct: 30, maxPct: null })).toBe("일봉 최근 1일 이내 종가가 20일 전보다 +30% 이상인 봉이 있다");
  expect(conditionSentence({ kind: "near_extreme", period: "D", recentBars: 1, extreme: "high", n: 200, withinPct: 5 })).toBe("일봉 최근 1일 이내 종가가 200일 최고가에서 5% 안인 봉이 있다");
  expect(conditionSentence({ kind: "surge", period: "D", recentBars: 1, field: "volume", n: 20, times: 3 })).toBe("일봉 최근 1일 이내 거래량이 직전 20일 평균의 3배 이상인 봉이 있다");
  expect(conditionSentence({ kind: "ma_position", period: "D", recentBars: 1, field: "close", method: "sma", length: 20, side: "above" })).toBe("일봉 최근 1일 이내 종가가 20일 이동평균 위인 봉이 있다");
  expect(conditionSentence({ kind: "ma_alignment", period: "D", recentBars: 1, method: "sma", lengths: [5, 20, 60, 120], order: "bullish" })).toBe("일봉 최근 1일 이내 5·20·60·120일 이동평균이 정배열인 봉이 있다");
  expect(conditionSentence({ kind: "ma_cross", period: "D", recentBars: 5, method: "sma", fast: 5, slow: 20, direction: "up" })).toBe("일봉 최근 5일 이내 5일선이 20일선을 위로 교차한 봉이 있다");
  expect(conditionSentence({ kind: "rsi", period: "D", recentBars: 3, length: 14, test: { kind: "breakout", value: 30, direction: "up" } })).toBe("일봉 최근 3일 이내 RSI(14)가 30을 위로 돌파한 봉이 있다");
  const ichimoku = { conversion: 9, base: 26, spanB: 52, displacement: 26 };
  expect(conditionSentence({ kind: "ichimoku", period: "D", recentBars: 1, ...ichimoku, test: { kind: "cloud", side: "above" } })).toBe("일봉 최근 1일 이내 종가가 일목 구름 위인 봉이 있다");
  expect(conditionSentence({ kind: "market_cap", min: 300_000_000_000, max: null })).toBe("시가총액이 3,000억 원 이상이다");
});

test("신저가 문장은 값에 따라 신저가·신저거래량·신저거래대금이다", () => {
  expect(conditionSentence({ kind: "new_low", period: "W", recentBars: 1, field: "close", n: 52 })).toBe("주봉 최근 1주 이내 종가가 52주 신저가인 봉이 있다");
  expect(conditionSentence({ kind: "new_low", period: "D", recentBars: 5, field: "volume", n: 60 })).toBe("일봉 최근 5일 이내 거래량이 60일 신저거래량인 봉이 있다");
  expect(conditionSentence({ kind: "new_low", period: "M", recentBars: 1, field: "traded_value", n: 12 })).toBe("월봉 최근 1개월 이내 거래대금이 12개월 신저거래대금인 봉이 있다");
});

test("값 범위 문장은 값의 단위로 한쪽이나 두 끝을 적는다", () => {
  expect(conditionSentence({ kind: "value_range", period: "M", recentBars: 2, field: "close", min: 1000, max: 5000 })).toBe("월봉 최근 2개월 이내 종가가 1,000원 이상 5,000원 이하인 봉이 있다");
  expect(conditionSentence({ kind: "value_range", period: "D", recentBars: 1, field: "volume", min: null, max: 10_000 })).toBe("일봉 최근 1일 이내 거래량이 10,000주 이하인 봉이 있다");
  expect(conditionSentence({ kind: "value_range", period: "W", recentBars: 3, field: "traded_value", min: 50_000_000, max: 25_000_000_000 })).toBe("주봉 최근 3주 이내 거래대금이 0.5억 원 이상 250억 원 이하인 봉이 있다");
});

test("등락률 문장은 부호를 붙이고 비교 봉을 그 줄의 단위로 센다", () => {
  expect(conditionSentence({ kind: "change", period: "W", recentBars: 1, back: 1, minPct: -10, maxPct: -3 })).toBe("주봉 최근 1주 이내 종가가 1주 전보다 −10% 이상 −3% 이하인 봉이 있다");
  expect(conditionSentence({ kind: "change", period: "M", recentBars: 4, back: 6, minPct: null, maxPct: 0 })).toBe("월봉 최근 4개월 이내 종가가 6개월 전보다 0% 이하인 봉이 있다");
});

test("고점·저점 거리와 거래 급증 문장", () => {
  expect(conditionSentence({ kind: "near_extreme", period: "M", recentBars: 3, extreme: "low", n: 12, withinPct: 2.5 })).toBe("월봉 최근 3개월 이내 종가가 12개월 최저가에서 2.5% 안인 봉이 있다");
  expect(conditionSentence({ kind: "surge", period: "W", recentBars: 2, field: "traded_value", n: 4, times: 1.5 })).toBe("주봉 최근 2주 이내 거래대금이 직전 4주 평균의 1.5배 이상인 봉이 있다");
});

test("거래량 % 문장은 봉 주기에 따라 전일·전주·전월대비로 적는다", () => {
  expect(conditionSentence({ kind: "volume_percent", period: "D", recentBars: 1, minPct: 200 })).toBe("일봉 최근 1일 이내 전일대비 거래량 200% 이상인 봉이 있다");
  expect(conditionSentence({ kind: "volume_percent", period: "W", recentBars: 3, minPct: 150.5 })).toBe("주봉 최근 3주 이내 전주대비 거래량 150.5% 이상인 봉이 있다");
  expect(conditionSentence({ kind: "volume_percent", period: "M", recentBars: 2, minPct: 1000 })).toBe("월봉 최근 2개월 이내 전월대비 거래량 1,000% 이상인 봉이 있다");
});

test("거래량 기준봉 고가 돌파 문장은 기준봉 기간을 봉 주기 단위로 적고 필요한 봉 수는 N+1이다", () => {
  expect(conditionSentence({ kind: "volume_pivot_breakout", period: "D", recentBars: 1, n: 4 })).toBe("일봉 최근 1일 이내 고가가 직전 4일 중 거래량이 가장 많은 봉의 고가를 돌파한 봉이 있다");
  expect(conditionSentence({ kind: "volume_pivot_breakout", period: "W", recentBars: 6, n: 2 })).toBe("주봉 최근 6주 이내 고가가 직전 2주 중 거래량이 가장 많은 봉의 고가를 돌파한 봉이 있다");
  expect(conditionNeededBars({ kind: "volume_pivot_breakout", period: "D", recentBars: 1, n: 4 })).toBe(5);
  expect(conditionNeededBars({ kind: "volume_pivot_breakout", period: "5m", recentBars: 6, n: 4 })).toBe(10);
});

test("이동평균 문장은 단순과 지수를 가르고, 종가와의 교차도 쓴다", () => {
  expect(conditionSentence({ kind: "ma_position", period: "W", recentBars: 1, field: "low", method: "ema", length: 60, side: "below" })).toBe("주봉 최근 1주 이내 저가가 60주 지수 이동평균 아래인 봉이 있다");
  expect(conditionSentence({ kind: "ma_alignment", period: "M", recentBars: 3, method: "ema", lengths: [20, 60], order: "bearish" })).toBe("월봉 최근 3개월 이내 20·60개월 지수 이동평균이 역배열인 봉이 있다");
  expect(conditionSentence({ kind: "ma_cross", period: "D", recentBars: 1, method: "sma", fast: null, slow: 20, direction: "down" })).toBe("일봉 최근 1일 이내 종가가 20일선을 아래로 교차한 봉이 있다");
  expect(conditionSentence({ kind: "ma_cross", period: "W", recentBars: 2, method: "ema", fast: 12, slow: 26, direction: "up" })).toBe("주봉 최근 2주 이내 12주 지수 이동평균이 26주 지수 이동평균을 위로 교차한 봉이 있다");
});

test("RSI 문장은 범위와 돌파를 가르고 조사를 값에 맞춘다", () => {
  expect(conditionSentence({ kind: "rsi", period: "D", recentBars: 1, length: 14, test: { kind: "range", min: null, max: 30 } })).toBe("일봉 최근 1일 이내 RSI(14)가 30 이하인 봉이 있다");
  expect(conditionSentence({ kind: "rsi", period: "W", recentBars: 4, length: 9, test: { kind: "range", min: 30, max: 70 } })).toBe("주봉 최근 4주 이내 RSI(9)가 30 이상 70 이하인 봉이 있다");
  expect(conditionSentence({ kind: "rsi", period: "M", recentBars: 1, length: 14, test: { kind: "breakout", value: 25, direction: "down" } })).toBe("월봉 최근 1개월 이내 RSI(14)가 25를 아래로 돌파한 봉이 있다");
});

test("MACD 문장은 시그널 교차, 0선 돌파, 시그널 대비를 가른다", () => {
  const macd = { fast: 12, slow: 26, signal: 9 };
  expect(conditionSentence({ kind: "macd", period: "D", recentBars: 1, ...macd, test: { kind: "signal_cross", direction: "up" } })).toBe("일봉 최근 1일 이내 MACD(12·26·9)가 시그널을 위로 교차한 봉이 있다");
  expect(conditionSentence({ kind: "macd", period: "M", recentBars: 2, ...macd, test: { kind: "zero_breakout", direction: "down" } })).toBe("월봉 최근 2개월 이내 MACD(12·26·9)가 0선을 아래로 돌파한 봉이 있다");
  expect(conditionSentence({ kind: "macd", period: "W", recentBars: 1, fast: 5, slow: 35, signal: 5, test: { kind: "vs_signal", side: "above" } })).toBe("주봉 최근 1주 이내 MACD(5·35·5)가 시그널 위인 봉이 있다");
});

test("스토캐스틱과 볼린저 밴드 문장", () => {
  const stochastic = { k: 5, d: 3, smooth: 3 };
  expect(conditionSentence({ kind: "stochastic", period: "D", recentBars: 3, ...stochastic, test: { kind: "cross", direction: "up" } })).toBe("일봉 최근 3일 이내 스토캐스틱(5·3·3) %K가 %D를 위로 교차한 봉이 있다");
  expect(conditionSentence({ kind: "stochastic", period: "W", recentBars: 1, ...stochastic, test: { kind: "range", min: null, max: 20 } })).toBe("주봉 최근 1주 이내 스토캐스틱(5·3·3) %K가 20 이하인 봉이 있다");
  expect(conditionSentence({ kind: "bollinger", period: "D", recentBars: 1, length: 20, k: 2, test: { kind: "outside", side: "above" } })).toBe("일봉 최근 1일 이내 종가가 볼린저 밴드(20·2) 상단 위인 봉이 있다");
  expect(conditionSentence({ kind: "bollinger", period: "W", recentBars: 2, length: 20, k: 2.5, test: { kind: "outside", side: "below" } })).toBe("주봉 최근 2주 이내 종가가 볼린저 밴드(20·2.5) 하단 아래인 봉이 있다");
  expect(conditionSentence({ kind: "bollinger", period: "M", recentBars: 1, length: 20, k: 2, test: { kind: "cross", band: "lower", direction: "up" } })).toBe("월봉 최근 1개월 이내 종가가 볼린저 밴드(20·2) 하단을 위로 교차한 봉이 있다");
});

test("일목 문장은 차트 기본 설정이면 설정값을 빼고, 다르면 적는다", () => {
  const chartDefault = { conversion: 9, base: 26, spanB: 52, displacement: 26 };
  expect(conditionSentence({ kind: "ichimoku", period: "D", recentBars: 5, ...chartDefault, test: { kind: "cross", direction: "up" } })).toBe("일봉 최근 5일 이내 일목 전환선이 기준선을 위로 교차한 봉이 있다");
  expect(conditionSentence({ kind: "ichimoku", period: "M", recentBars: 1, conversion: 10, base: 30, spanB: 60, displacement: 30, test: { kind: "cloud", side: "below" } })).toBe(
    "월봉 최근 1개월 이내 종가가 일목(10·30·60·30) 구름 아래인 봉이 있다",
  );
  expect(conditionSentence({ kind: "ichimoku", period: "W", recentBars: 2, ...chartDefault, test: { kind: "cloud", side: "above" } })).toBe("주봉 최근 2주 이내 종가가 일목 구름 위인 봉이 있다");
});

test("시가총액 문장은 봉 주기와 M 없이 억 원으로 적는다", () => {
  expect(conditionSentence({ kind: "market_cap", min: null, max: 100_000_000_000 })).toBe("시가총액이 1,000억 원 이하다");
  expect(conditionSentence({ kind: "market_cap", min: 50_000_000_000, max: 3_000_000_000_000 })).toBe("시가총액이 500억 원 이상 30,000억 원 이하다");
});

test("수급·미시 조건 문장은 최근 일수와 백만 원·횟수로 적는다", () => {
  expect(conditionSentence({ kind: "program_net_buy", days: 5, minMillionWon: 1000, maxMillionWon: null })).toBe("최근 5일 프로그램 순매수가 1,000백만 원 이상이다");
  expect(conditionSentence({ kind: "program_net_buy", days: 3, minMillionWon: -500, maxMillionWon: 2000 })).toBe("최근 3일 프로그램 순매수가 −500백만 원 이상 2,000백만 원 이하다");
  expect(conditionSentence({ kind: "whale_net_buy", days: 10, minMillionWon: 500, maxMillionWon: null })).toBe("최근 10일 고래 순매수가 500백만 원 이상이다");
  expect(conditionSentence({ kind: "vi_triggered", days: 5, minCount: 2 })).toBe("최근 5일 VI 발동이 2회 이상이다");
});

test("조건식의 봉 주기는 봉으로 따지는 첫 줄의 것이다", () => {
  expect(screenPeriod(screenOf([newHigh("W", "high", 52, 1), newHigh("D", "close", 20, 1)]))).toBe("W");
  expect(screenPeriod(screenOf([marketCap, newHigh("M", "high", 12, 1)]))).toBe("M");
  expect(screenPeriod(screenOf([{ kind: "program_net_buy", days: 5, minMillionWon: 100, maxMillionWon: null }, newHigh("W", "high", 52, 1)]))).toBe("W");
  expect(screenPeriod(screenOf([{ kind: "market_cap", min: null, max: 100_000_000_000 }]))).toBe("D");
  expect(screenPeriod(screenOf([{ kind: "vi_triggered", days: 5, minCount: 1 }]))).toBe("D");
});

test("제외 목록은 저장 순서와 상관없이 종류, 상태 순으로 보인다", () => {
  expect(excludedInOrder(["trading_halted", "etf", "managed", "spac"])).toEqual(["etf", "spac", "managed", "trading_halted"]);
  expect(excludedInOrder([])).toEqual([]);
});

test("시장 칩은 저장 순서와 상관없이 코스피, 코스닥 순으로 보인다", () => {
  expect(marketsInOrder(["kosdaq", "kospi"])).toEqual(["kospi", "kosdaq"]);
  expect(marketsInOrder(["kosdaq"])).toEqual(["kosdaq"]);
  expect(marketsInOrder([])).toEqual([]);
});

test("날짜는 기준과 같은 해면 연도를 빼고 요일을 붙인다", () => {
  expect(dayLabel("2026-11-10", "2026-11-11")).toBe("11-10(화)");
  expect(dayLabel("2025-12-30", "2026-01-02")).toBe("2025-12-30(화)");
});

test("맞은 날짜가 기준 관측일의 봉이면 당일·이번 주·이번 달로 보인다", () => {
  const daily = screenOf([newHigh("D", "high", 200, 1)]);
  expect(matchedDateText(daily, { matchedDate: "2026-11-10" }, "2026-11-10")).toEqual({ text: "당일", current: true });
  expect(matchedDateText(daily, { matchedDate: "2026-11-06" }, "2026-11-10")).toEqual({ text: "11-06", current: false });
  expect(matchedDateText(daily, { matchedDate: "2025-12-30" }, "2026-01-02")).toEqual({ text: "2025-12-30", current: false });

  const weekly = screenOf([newHigh("W", "close", 52, 1)]);
  expect(matchedDateText(weekly, { matchedDate: "2026-11-09" }, "2026-11-11")).toEqual({ text: "이번 주", current: true });
  expect(matchedDateText(weekly, { matchedDate: "2025-12-29" }, "2026-01-02")).toEqual({ text: "이번 주", current: true });
  expect(matchedDateText(weekly, { matchedDate: "2026-11-02" }, "2026-11-11")).toEqual({ text: "11-02 주", current: false });

  const monthly = screenOf([newHigh("M", "low", 12, 1)]);
  expect(matchedDateText(monthly, { matchedDate: "2026-11-02" }, "2026-11-10")).toEqual({ text: "이번 달", current: true });
  expect(matchedDateText(monthly, { matchedDate: "2026-10-01" }, "2026-11-10")).toEqual({ text: "10월", current: false });
  expect(matchedDateText(monthly, { matchedDate: "2025-12-01" }, "2026-01-05")).toEqual({ text: "2025년 12월", current: false });
});

test("맞은 날짜는 봉으로 따지는 첫 줄의 봉 주기로 보이고, 그런 줄이 없으면 일봉으로 보인다", () => {
  const weeklyFirst = screenOf([newHigh("W", "close", 52, 1), newHigh("D", "volume", 20, 1)]);
  expect(matchedDateText(weeklyFirst, { matchedDate: "2026-11-09" }, "2026-11-11")).toEqual({ text: "이번 주", current: true });
  expect(matchedDateText(weeklyFirst, { matchedDate: "2026-11-02" }, "2026-11-11")).toEqual({ text: "11-02 주", current: false });

  const dailyFirst = screenOf([newHigh("D", "volume", 20, 1), newHigh("W", "close", 52, 1)]);
  expect(matchedDateText(dailyFirst, { matchedDate: "2026-11-09" }, "2026-11-11")).toEqual({ text: "11-09", current: false });

  const capFirst = screenOf([marketCap, newHigh("M", "high", 12, 1)]);
  expect(matchedDateText(capFirst, { matchedDate: "2026-11-02" }, "2026-11-10")).toEqual({ text: "이번 달", current: true });

  const capOnly = screenOf([marketCap]);
  expect(matchedDateText(capOnly, { matchedDate: "2026-11-10" }, "2026-11-10")).toEqual({ text: "당일", current: true });
  expect(matchedDateText(capOnly, { matchedDate: "2026-11-09" }, "2026-11-10")).toEqual({ text: "11-09", current: false });

  expect(matchedDateText(screenOf([]), { matchedDate: "2026-11-10" }, "2026-11-10")).toEqual({ text: "당일", current: true });
});

const row = (symbol: string, name: string, close: number, changeRate: number | null, matchedDate: string): ScreenerRow => ({
  symbol,
  name,
  close,
  changeRate,
  matchedDate,
  latestBarDate: "2026-11-10",
  provisional: false,
});
const rows: readonly ScreenerRow[] = [
  row("000100", "나", 5000, 1.5, "2026-11-10"),
  row("000200", "가", 7000, null, "2026-11-06"),
  row("000300", "다", 3000, -2, "2026-11-10"),
  row("000050", "라", 7000, 3, "2026-11-06"),
];
const order = (sorted: readonly ScreenerRow[]) => sorted.map((r) => r.symbol);

test("결과는 기본으로 맞은 날짜 최신순이고, 같으면 종목코드 순이다", () => {
  expect(order(sortRows(rows, DEFAULT_SORT))).toEqual(["000100", "000300", "000050", "000200"]);
});

const kst = (time: string) => Date.parse(`${time}+09:00`) / 1000;

test("분봉과 일봉이 섞이면 맞은 날이 늦은 행이 먼저이고, 같은 날이면 분봉 시각이 늦은 행이 먼저, 시각이 없는 행이 뒤다", () => {
  const mixed: ScreenerRow[] = [
    { ...row("000100", "가", 5000, 1, "2026-11-09"), matchedAt: kst("2026-11-09T15:00:00") },
    row("000200", "나", 5000, 1, "2026-11-10"),
    { ...row("000300", "다", 5000, 1, "2026-11-10"), matchedAt: kst("2026-11-10T08:00:00") },
    { ...row("000400", "라", 5000, 1, "2026-11-10"), matchedAt: kst("2026-11-10T10:00:00") },
    row("000500", "마", 5000, 1, "2026-11-09"),
  ];

  expect(order(sortRows(mixed, DEFAULT_SORT))).toEqual(["000400", "000300", "000200", "000100", "000500"]);
  expect(order(sortRows(mixed, { key: "matchedDate", descending: false }))).toEqual(["000500", "000100", "000200", "000300", "000400"]);
});

test("열을 바꿔 정렬해도 같은 값은 종목코드 순이고, 등락률이 없는 행은 늘 끝이다", () => {
  expect(order(sortRows(rows, { key: "close", descending: true }))).toEqual(["000050", "000200", "000100", "000300"]);
  expect(order(sortRows(rows, { key: "changeRate", descending: true }))).toEqual(["000050", "000100", "000300", "000200"]);
  expect(order(sortRows(rows, { key: "changeRate", descending: false }))).toEqual(["000300", "000100", "000050", "000200"]);
  expect(order(sortRows(rows, { key: "name", descending: false }))).toEqual(["000200", "000100", "000300", "000050"]);
  expect(order(rows)).toEqual(["000100", "000200", "000300", "000050"]);
});

test("같은 열 머리를 다시 누르면 방향이 뒤집히고, 새 열은 이름만 오름차순으로 시작한다", () => {
  const byClose = nextSort(DEFAULT_SORT, "close");
  expect(byClose).toEqual({ key: "close", descending: true });
  expect(nextSort(byClose, "close")).toEqual({ key: "close", descending: false });
  expect(nextSort(byClose, "name")).toEqual({ key: "name", descending: false });
  expect(nextSort(DEFAULT_SORT, "matchedDate")).toEqual({ key: "matchedDate", descending: false });
});

const ready: ScreenerStatus = {
  lastDay: "2026-11-10",
  needDay: "2026-11-10",
  todayAvailable: false,
  fullHistory: { done: 3960, total: 3960 },
  unconfirmed: 0,
  update: null,
  refetch: EMPTY_REFETCH_STATUS,
};
const running = (phase: "symbols" | "recent" | "refetch" | "backfill", full = false, origin: "manual" | "startup" | "auto_refetch" = "manual") => ({
  phase,
  done: 12,
  total: 3960,
  error: null,
  full,
  origin,
});
const stopped = {
  ...running("recent"),
  error: { code: "kiwoom_unavailable" as const, message: "키움 조회가 응답하지 않습니다", reason: "kiwoom_error" as const, retryAt: null, manualActionRequired: false },
};
const pendingRefetch: ScreenerStatus = {
  ...ready,
  refetch: { ...EMPTY_REFETCH_STATUS, pendingCount: 2, pendingSample: ["300001", "300002"] },
};
const fullRefetchPending: ScreenerStatus = {
  ...ready,
  refetch: { ...EMPTY_REFETCH_STATUS, fullRefetchPending: true },
};

test("실행은 빈 저장소, 직전 관측일이 없는 저장소, 최근 채우기, 수정 이력 재조회 중에만 막힌다", () => {
  expect(PHASE_LABEL.refetch).toBe("수정 이력 다시 받기");
  expect(runBlock(ready)).toBeNull();
  expect(runBlock({ ...ready, lastDay: null })).toBe("empty");
  expect(runBlock({ ...ready, lastDay: "2026-11-06" })).toBe("missing_day");
  expect(runBlock({ ...ready, update: running("recent") })).toBe("updating");
  expect(runBlock({ ...ready, update: running("refetch", false, "auto_refetch") })).toBe("refetching");
  expect(runBlock({ ...ready, update: running("backfill", true) })).toBe("refetching");
  expect(runBlock({ ...ready, update: running("backfill") })).toBeNull();
  expect(runBlock(pendingRefetch)).toBe("refetch_pending");
  expect(runBlock(fullRefetchPending)).toBe("refetch_pending");
  expect(runBlock({ ...pendingRefetch, update: running("symbols") })).toBe("refetching");
  expect(runBlock({ ...ready, update: stopped })).toBeNull();
  expect(runBlock({ ...ready, lastDay: "2026-11-06", update: stopped })).toBe("missing_day");
  expect(runBlock({ ...ready, needDay: null })).toBeNull();
});

test("위쪽 띠는 업데이트가 돌거나 멈췄을 때와 실행이 막혔을 때만 보인다", () => {
  expect(showsUpdateBand(ready)).toBe(false);
  expect(showsUpdateBand({ ...ready, update: running("backfill") })).toBe(true);
  expect(showsUpdateBand({ ...ready, update: running("refetch", false, "auto_refetch") })).toBe(true);
  expect(showsUpdateBand({ ...ready, update: stopped })).toBe(true);
  expect(showsUpdateBand({ ...ready, lastDay: null })).toBe(true);
  expect(showsUpdateBand({ ...ready, lastDay: "2026-11-06" })).toBe(true);
  expect(showsUpdateBand(pendingRefetch)).toBe(true);
  expect(showsUpdateBand(fullRefetchPending)).toBe(true);
});

const stoppedAtStart = { ...running("symbols"), done: 0, error: stopped.error };

test.each<[string, ScreenerStatus, UpdateBandKind | null]>([
  ["정상", ready, null],
  ["종목 목록 받는 중", { ...ready, update: running("symbols") }, "running"],
  ["최근 채우는 중", { ...ready, update: running("recent") }, "running"],
  ["수정 이력 다시 받는 중", { ...ready, update: running("refetch", false, "auto_refetch") }, "running"],
  ["과거 이어 받는 중", { ...ready, update: running("backfill") }, "running"],
  ["수정 이력 확인 대기", pendingRefetch, "refetch_pending"],
  ["중단된 전체 다시 받기 대기", fullRefetchPending, "refetch_pending"],
  ["도중에 멈춤", { ...ready, update: stopped }, "stopped"],
  ["시작하자마자 멈춤", { ...ready, update: stoppedAtStart }, "stopped"],
  ["빈 저장소", { ...ready, lastDay: null }, "empty"],
  ["직전 관측일 없음", { ...ready, lastDay: "2026-11-06" }, "missing_day"],
  ["빈 저장소에서 시작하자마자 멈춤", { ...ready, lastDay: null, update: stoppedAtStart }, "stopped"],
  ["직전 관측일 없이 도중에 멈춤", { ...ready, lastDay: "2026-11-06", update: stopped }, "stopped"],
  ["빈 저장소에서 처음 받는 중", { ...ready, lastDay: null, update: running("symbols") }, "running"],
  ["필요한 관측일이 없음", { ...ready, needDay: null }, null],
  ["필요한 관측일이 없고 오래된 저장소", { ...ready, lastDay: "2026-11-06", needDay: null }, null],
])("위쪽 띠 갈래: %s", (_, status, kind) => {
  expect(updateBandKind(status)).toBe(kind);
  expect(showsUpdateBand(status)).toBe(kind !== null);
});

test("멈춘 업데이트의 다시 시도는 서버가 준 시각의 그 초가 다 지나야 열린다", () => {
  const kst = (clock: string) => Date.parse(`2026-11-11T${clock}+09:00`);
  const gated = { ...stopped.error, retryAt: kst("10:42:30") / 1000 };
  const ready = { kind: "ready", note: "다시 시도하면 남은 것만 받습니다." };
  expect(updateRetry(gated, kst("10:42:00"))).toEqual({ kind: "waiting", opensAt: kst("10:42:31") / 1000, from: "10:42:31부터", note: "10:42:31부터 다시 시도할 수 있습니다." });
  expect(updateRetry(gated, kst("10:42:30.999"))).toMatchObject({ kind: "waiting" });
  expect(updateRetry(gated, kst("10:42:31"))).toEqual(ready);
  expect(updateRetry(gated, kst("10:45:00"))).toEqual(ready);
});

test("서버가 다시 시도할 시각을 주지 않았으면 바로 다시 시도할 수 있다", () => {
  expect(updateRetry(stopped.error, Date.parse("2026-11-11T10:42:00+09:00"))).toEqual({ kind: "ready", note: "다시 시도하면 남은 것만 받습니다." });
});

test("운영자가 확인해야 하는 오류는 시각과 상관없이 다시 시도를 내밀지 않는다", () => {
  const now = Date.parse("2026-11-11T10:42:00+09:00");
  const operator = { ...stopped.error, manualActionRequired: true };
  expect(updateRetry(operator, now)).toEqual({ kind: "operator" });
  expect(updateRetry({ ...operator, retryAt: now / 1000 + 30 }, now)).toEqual({ kind: "operator" });
});

test("오늘 봉은 오늘 자료를 받을 수 있거나 이미 받았을 때 확정이다", () => {
  expect(todayConfirmed({ ...ready, todayAvailable: true })).toBe(true);
  expect(todayConfirmed({ ...ready, todayAvailable: true, lastDay: null })).toBe(true);
  expect(todayConfirmed({ ...ready, lastDay: "2026-11-11" })).toBe(true);
  expect(todayConfirmed({ ...ready, lastDay: "2026-11-11", needDay: null })).toBe(false);
  expect(todayConfirmed(ready)).toBe(false);
});

test("대기 중 다음 상태 조회는 KST 20:00이나 자정에서 5초 뒤다", () => {
  const at = (kst: string) => Date.parse(`${kst}+09:00`);
  expect(msUntilStatusTurns(at("2026-11-11T19:59:00"))).toBe(65_000);
  expect(msUntilStatusTurns(at("2026-11-11T20:00:00"))).toBe(4 * 3_600_000 + 5_000);
  expect(msUntilStatusTurns(at("2026-11-11T23:59:00"))).toBe(65_000);
  expect(msUntilStatusTurns(at("2026-11-12T00:00:00"))).toBe(20 * 3_600_000 + 5_000);
});

test("최근 기간 문장은 마지막 봉을 포함하고 D/W/M 단위를 사용한다", () => {
  for (const [period, label, unit] of [["D", "일봉", "일"], ["W", "주봉", "주"], ["M", "월봉", "개월"]] as const) {
    for (const recentBars of [1, 100, 260]) expect(conditionSentence({ ...newHigh(period, "high", 2, 1), recentBars })).toBe(`${label} 최근 ${recentBars}${unit} 이내 고가가 2${unit} 신고가인 봉이 있다`);
  }
});

test("분봉 주기와 조건 문장·필요 봉 수·미수집 집계를 계산한다", () => {
  expect(MINUTE_PERIODS).toEqual(["1m", "3m", "5m", "10m", "15m", "30m", "60m"]);
  expect(MINUTE_PERIODS).not.toContain("120m");
  expect(MINUTE_PERIODS).not.toContain("240m");
  expect(isMinutePeriod("5m")).toBe(true);
  expect(isMinutePeriod("D")).toBe(false);
  expect(MINUTE_RETENTION["5m"]).toEqual({ bars: 770, days: 10 });
  expect(conditionSentence(newHigh("5m", "high", 60, 3))).toBe("5분봉 최근 3봉 이내 고가가 60봉 신고가인 봉이 있다");
  expect(conditionSentence({ kind: "volume_percent", period: "15m", recentBars: 2, minPct: 200 })).toBe("15분봉 최근 2봉 이내 직전 봉 대비 거래량 200% 이상인 봉이 있다");
  expect(conditionNeededBars({ kind: "new_high", period: "5m", recentBars: 3, field: "high", n: 60 })).toBe(62);
  expect(conditionNeededBars({ kind: "surge", period: "5m", recentBars: 1, field: "volume", n: 20, times: 3 })).toBe(21);
  expect(conditionNeededBars({ kind: "ichimoku", period: "5m", recentBars: 2, conversion: 9, base: 26, spanB: 52, displacement: 26, test: { kind: "cloud", side: "above" } })).toBe(78);
  const mixed = screenOf([newHigh("D", "high", 60, 1), newHigh("15m", "close", 20, 2)]);
  expect(hasMinuteConditions(mixed)).toBe(true);
  expect(firstMinutePeriod(mixed)).toBe("15m");
});

test("분봉 matchedAt은 오늘이면 HH:MM, 지난 날이면 MM/DD HH:MM으로 보이고 정렬에도 쓰인다", () => {
  const minuteScreen = screenOf([newHigh("5m", "high", 20, 1)]);
  const today1005 = Date.parse("2026-12-03T10:05:00+09:00") / 1000;
  const prev1530 = Date.parse("2026-12-02T15:30:00+09:00") / 1000;
  expect(matchedDateText(minuteScreen, { matchedDate: "2026-12-03", matchedAt: today1005 }, "2026-12-03")).toEqual({ text: "10:05", current: true });
  expect(matchedDateText(minuteScreen, { matchedDate: "2026-12-02", matchedAt: prev1530 }, "2026-12-03")).toEqual({ text: "12/02 15:30", current: false });
  expect(minutePeriodBadge({ period: "5m", barStart: today1005, confirmed: true }, "open", "2026-12-03")).toBe("5분봉 10:05 확정");
  expect(minutePeriodBadge({ period: "5m", barStart: today1005, confirmed: false }, "open", "2026-12-03")).toBe("5분봉 10:05 진행 중");
  expect(minutePeriodBadge({ period: "5m", barStart: prev1530, confirmed: true }, "pre_open", "2026-12-03")).toBe("5분봉 12/02 15:30 기준");
  const next = nextMinuteConfirm({ session: "open", periods: [{ period: "5m", barStart: today1005, confirmed: true }] }, "2026-12-03", "confirmed");
  expect(next).toEqual({
    period: "5m",
    barStart: Date.parse("2026-12-03T10:10:00+09:00") / 1000,
    confirmAtMs: Date.parse("2026-12-03T10:15:10+09:00"),
  });
  expect(nextMinuteConfirm({ session: "open", periods: [{ period: "5m", barStart: today1005, confirmed: false }] }, "2026-12-03", "current")).toBeNull();
  const minuteRows: ScreenerRow[] = [
    { ...row("000100", "가", 5000, 1, "2026-12-03"), matchedAt: Date.parse("2026-12-03T10:00:00+09:00") / 1000 },
    { ...row("000200", "나", 5000, 1, "2026-12-03"), matchedAt: today1005 },
  ];
  expect(order(sortRows(minuteRows, DEFAULT_SORT))).toEqual(["000200", "000100"]);
});

test("일목 교차 조건의 필요 봉 수는 선행스팬 이동분(displacement)을 포함한다", () => {
  expect(
    conditionNeededBars({
      kind: "ichimoku",
      period: "5m",
      recentBars: 1,
      conversion: 9,
      base: 26,
      spanB: 52,
      displacement: 26,
      test: { kind: "cross", direction: "up" },
    }),
  ).toBe(78);
  expect(
    conditionNeededBars({
      kind: "ichimoku",
      period: "1m",
      recentBars: 1,
      conversion: 9,
      base: 26,
      spanB: 750,
      displacement: 26,
      test: { kind: "cross", direction: "up" },
    }),
  ).toBe(776);
});

test("개장 지연일의 첫 분봉과 마감 봉은 그날 거래 시간으로 확정 시각을 정한다", () => {
  const ms = (clock: string): number => Date.parse(`2026-11-19T${clock}+09:00`);
  const csat = { openMinute: 600, closeMinute: 990 };
  const next = (barStart: number) => nextMinuteConfirm({ session: "open", periods: [{ period: "5m", barStart, confirmed: true }] }, "2026-11-19", "confirmed", undefined, csat);
  expect(next(Date.parse("2026-11-18T15:30:00+09:00") / 1000)).toEqual({ period: "5m", barStart: ms("10:00:00") / 1000, confirmAtMs: ms("10:05:10") });
  expect(next(ms("16:15:00") / 1000)).toEqual({ period: "5m", barStart: ms("16:30:00") / 1000, confirmAtMs: ms("16:31:10") });
});

test("nextMinuteConfirm은 장마감 동시호가 걸쳐 있는 봉과 60분봉 종료를 서버 확정 시각 규칙과 일치시킨다", () => {
  const sec = (hm: string) => Date.parse(`2026-12-03T${hm}:00+09:00`) / 1000;
  const ms = (hms: string) => Date.parse(`2026-12-03T${hms}+09:00`);

  expect(nextMinuteConfirm({ session: "open", periods: [{ period: "3m", barStart: sec("15:15"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "3m",
    barStart: sec("15:18"),
    confirmAtMs: ms("15:21:10"),
  });
  expect(nextMinuteConfirm({ session: "closing_auction", periods: [{ period: "3m", barStart: sec("15:18"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "3m",
    barStart: sec("15:30"),
    confirmAtMs: ms("15:31:10"),
  });
  expect(nextMinuteConfirm({ session: "open", periods: [{ period: "15m", barStart: sec("15:00"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "15m",
    barStart: sec("15:15"),
    confirmAtMs: ms("15:30:10"),
  });
  expect(nextMinuteConfirm({ session: "closing_auction", periods: [{ period: "15m", barStart: sec("15:00"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "15m",
    barStart: sec("15:15"),
    confirmAtMs: ms("15:30:10"),
  });
  expect(nextMinuteConfirm({ session: "open", periods: [{ period: "30m", barStart: sec("14:30"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "30m",
    barStart: sec("15:00"),
    confirmAtMs: ms("15:30:10"),
  });
  expect(nextMinuteConfirm({ session: "closing_auction", periods: [{ period: "30m", barStart: sec("15:00"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "30m",
    barStart: sec("15:30"),
    confirmAtMs: ms("15:31:10"),
  });
  expect(nextMinuteConfirm({ session: "open", periods: [{ period: "60m", barStart: sec("14:00"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "60m",
    barStart: sec("15:00"),
    confirmAtMs: ms("15:31:10"),
  });
  expect(nextMinuteConfirm({ session: "closing_auction", periods: [{ period: "60m", barStart: sec("14:00"), confirmed: true }] }, "2026-12-03", "confirmed")).toEqual({
    period: "60m",
    barStart: sec("15:00"),
    confirmAtMs: ms("15:31:10"),
  });
  expect(nextMinuteConfirm({ session: "open", periods: [{ period: "60m", barStart: sec("15:00"), confirmed: true }] }, "2026-12-03", "confirmed")).toBeNull();
  expect(nextMinuteConfirm({ session: "closing_auction", periods: [{ period: "60m", barStart: sec("15:00"), confirmed: true }] }, "2026-12-03", "confirmed")).toBeNull();
  expect(nextMinuteConfirm({ session: "closed", periods: [{ period: "15m", barStart: sec("15:15"), confirmed: true }] }, "2026-12-03", "confirmed", ms("15:30:15") / 1000)).toEqual({
    period: "15m",
    barStart: sec("15:30"),
    confirmAtMs: ms("15:31:10"),
  });
  expect(nextMinuteConfirm({ session: "closed", periods: [{ period: "15m", barStart: sec("15:15"), confirmed: true }] }, "2026-12-03", "confirmed", ms("15:31:15") / 1000)).toBeNull();
});

test("호가벽 도달과 호가 총잔량 우위 문장과 필요 봉 수를 생성한다", () => {
  expect(
    conditionSentence({
      kind: "quote_wall",
      period: "5m",
      recentBars: 1,
      side: "ask",
      basis: "same",
      test: "fresh_reach",
      minWallWon: 100_000_000,
    }),
  ).toBe("5분봉 최근 1봉 이내 고가가 매도 최대 잔량 가격(1억 원 이상)에 다가와 도달한 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_wall",
      period: "15m",
      recentBars: 3,
      side: "bid",
      basis: "previous",
      test: "break",
      minWallWon: null,
    }),
  ).toBe("15분봉 최근 3봉 이내 저가가 직전 봉 매수 최대 잔량 가격을 돌파한 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_wall",
      period: "1m",
      recentBars: 2,
      side: "ask",
      basis: "same",
      test: "reach",
      minWallWon: 50_000_000,
    }),
  ).toBe("1분봉 최근 2봉 이내 고가가 매도 최대 잔량 가격(0.5억 원 이상)에 도달한 봉이 있다");

  expect(
    conditionSentence({
      kind: "quote_totals",
      period: "5m",
      recentBars: 1,
      mode: "buy_dominant",
      minRatio: null,
      minTotalWon: null,
    }),
  ).toBe("5분봉 최근 1봉 이내 호가 총잔량이 매수 우위인 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_totals",
      period: "5m",
      recentBars: 2,
      mode: "sell_dominant",
      minRatio: 2,
      minTotalWon: 1_000_000_000,
    }),
  ).toBe("5분봉 최근 2봉 이내 호가 총잔량이 매도 우위(2배 이상 · 총잔량 10억 원 이상)인 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_totals",
      period: "3m",
      recentBars: 1,
      mode: "to_buy",
      minRatio: 1.5,
      minTotalWon: null,
    }),
  ).toBe("3분봉 최근 1봉 이내 호가 총잔량이 매도 우위에서 매수 우위(1.5배 이상)로 전환한 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_totals",
      period: "5m",
      recentBars: 1,
      mode: "to_sell",
      minRatio: null,
      minTotalWon: 500_000_000,
    }),
  ).toBe("5분봉 최근 1봉 이내 호가 총잔량이 매수 우위에서 매도 우위(총잔량 5억 원 이상)로 전환한 봉이 있다");

  expect(
    conditionNeededBars({ kind: "quote_wall", period: "5m", recentBars: 3, side: "ask", basis: "same", test: "fresh_reach", minWallWon: null }),
  ).toBe(3);
  expect(
    conditionNeededBars({ kind: "quote_wall", period: "5m", recentBars: 3, side: "ask", basis: "previous", test: "fresh_reach", minWallWon: null }),
  ).toBe(4);
  expect(
    conditionNeededBars({ kind: "quote_totals", period: "5m", recentBars: 2, mode: "buy_dominant", minRatio: null, minTotalWon: null }),
  ).toBe(2);
  expect(
    conditionNeededBars({ kind: "quote_totals", period: "5m", recentBars: 2, mode: "to_buy", minRatio: 1.5, minTotalWon: null }),
  ).toBe(3);

  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "range", min: 1.5, max: null },
      minTotalWon: null,
    }),
  ).toBe("5분봉 최근 1봉 이내 호가비가 1.5배 이상인 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "range", min: null, max: 0.5 },
      minTotalWon: null,
    }),
  ).toBe("5분봉 최근 1봉 이내 호가비가 0.5배 이하인 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 2,
      test: { kind: "range", min: 1.2, max: 3 },
      minTotalWon: 1_000_000_000,
    }),
  ).toBe("5분봉 최근 2봉 이내 호가비가 1.2배 이상 3배 이하(총잔량 10억 원 이상)인 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "3m",
      recentBars: 1,
      test: { kind: "breakout", value: 1, direction: "down" },
      minTotalWon: null,
    }),
  ).toBe("3분봉 최근 1봉 이내 호가비가 1배를 아래로 돌파한 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 2,
      test: { kind: "breakout", value: 1.5, direction: "up" },
      minTotalWon: 1_000_000_000,
    }),
  ).toBe("5분봉 최근 2봉 이내 호가비가 1.5배를 위로 돌파(총잔량 10억 원 이상)한 봉이 있다");
  expect(
    conditionNeededBars({ kind: "quote_ratio", period: "5m", recentBars: 2, test: { kind: "range", min: 1.5, max: null }, minTotalWon: null }),
  ).toBe(2);
  expect(
    conditionNeededBars({ kind: "quote_ratio", period: "5m", recentBars: 2, test: { kind: "breakout", value: 1, direction: "down" }, minTotalWon: null }),
  ).toBe(3);
});

test("호가비 연속 유지 문장·필요 봉 수·당일 정규 봉 수 상한을 계산한다", () => {
  expect(MINUTE_REGULAR_BARS_PER_DAY).toEqual({
    "1m": 381,
    "3m": 128,
    "5m": 77,
    "10m": 39,
    "15m": 27,
    "30m": 14,
    "60m": 7,
  });

  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "breakout", value: 1, direction: "up" },
      minTotalWon: null,
      streak: 3,
    }),
  ).toBe("5분봉 최근 1봉 이내 호가비가 1배를 위로 돌파한 뒤 3봉 이상 연속 유지한 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "range", min: 1.5, max: null },
      minTotalWon: null,
      streak: 3,
    }),
  ).toBe("5분봉 최근 1봉 이내 호가비가 1.5배 이상인 상태를 3봉 이상 연속 유지한 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 2,
      test: { kind: "range", min: 1.2, max: 3 },
      minTotalWon: 1_000_000_000,
      streak: 5,
    }),
  ).toBe("5분봉 최근 2봉 이내 호가비가 1.2배 이상 3배 이하인 상태를 5봉 이상 연속 유지(총잔량 10억 원 이상)한 봉이 있다");
  expect(
    conditionSentence({
      kind: "quote_ratio",
      period: "3m",
      recentBars: 2,
      test: { kind: "breakout", value: 0.8, direction: "down" },
      minTotalWon: 500_000_000,
      streak: 4,
    }),
  ).toBe("3분봉 최근 2봉 이내 호가비가 0.8배를 아래로 돌파한 뒤 4봉 이상 연속 유지(총잔량 5억 원 이상)한 봉이 있다");

  expect(
    conditionNeededBars({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "range", min: 1.5, max: null },
      minTotalWon: null,
      streak: 3,
    }),
  ).toBe(3);
  expect(
    conditionNeededBars({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 2,
      test: { kind: "range", min: 1.5, max: null },
      minTotalWon: null,
      streak: 3,
    }),
  ).toBe(4);
  expect(
    conditionNeededBars({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "breakout", value: 1, direction: "up" },
      minTotalWon: null,
      streak: 3,
    }),
  ).toBe(4);
  expect(
    conditionNeededBars({
      kind: "quote_ratio",
      period: "5m",
      recentBars: 2,
      test: { kind: "breakout", value: 1, direction: "up" },
      minTotalWon: null,
      streak: 3,
    }),
  ).toBe(5);
  expect(
    conditionNeededBars({
      kind: "quote_ratio",
      period: "1m",
      recentBars: 381,
      test: { kind: "breakout", value: 1, direction: "up" },
      minTotalWon: null,
      streak: 381,
    }),
  ).toBe(762);
});

test("순위 조건 문장은 종류와 순위로 읽고 봉 조건이 아니다", () => {
  expect(conditionSentence({ kind: "rank", by: "traded_value", within: 50 })).toBe("거래대금 순위 50위 안이다");
  expect(conditionSentence({ kind: "rank", by: "volume", within: 10 })).toBe("거래량 순위 10위 안이다");
  expect(conditionSentence({ kind: "rank", by: "gain", within: 200 })).toBe("상승률 순위 200위 안이다");
  expect(conditionSentence({ kind: "rank", by: "loss", within: 1000 })).toBe("하락률 순위 1,000위 안이다");
  expect(isBarKind("rank")).toBe(false);
  expect(isBarCondition({ kind: "rank", by: "gain", within: 5 })).toBe(false);
  expect(screenPeriod({ id: "r", name: "r", markets: [], exclude: [], conditions: [{ kind: "rank", by: "gain", within: 5 }] })).toBe("D");
});

test("순위 열은 작은 순위부터 정렬하고 첫 클릭은 오름차순이며 순위가 없는 행은 방향과 무관하게 끝이다", () => {
  const ranked: readonly ScreenerRow[] = [
    { ...row("000100", "나", 5000, 1.5, "2026-11-10"), ranks: { traded_value: 7 } },
    { ...row("000200", "가", 7000, 2, "2026-11-10") },
    { ...row("000300", "다", 3000, -2, "2026-11-10"), ranks: { traded_value: 2, volume: 9 } },
    { ...row("000050", "라", 7000, 3, "2026-11-10"), ranks: { traded_value: 2 } },
  ];
  const first = nextSort(DEFAULT_SORT, "rankTradedValue");
  expect(first).toEqual({ key: "rankTradedValue", descending: false });
  expect(order(sortRows(ranked, first))).toEqual(["000050", "000300", "000100", "000200"]);
  expect(order(sortRows(ranked, nextSort(first, "rankTradedValue")))).toEqual(["000100", "000050", "000300", "000200"]);
  expect(order(sortRows(ranked, { key: "rankVolume", descending: false }))).toEqual(["000300", "000050", "000100", "000200"]);
  expect(order(sortRows(ranked, { key: "rankGain", descending: true }))).toEqual(["000050", "000100", "000200", "000300"]);
});

test("거래량 기준봉 고가 돌파 옵션에 따라 필요 봉 수와 문장이 반영된다", () => {
  expect(conditionNeededBars({ kind: "volume_pivot_breakout", period: "D", recentBars: 1, n: 4 })).toBe(5);
  expect(conditionNeededBars({ kind: "volume_pivot_breakout", period: "D", recentBars: 1, n: 4, streak: 3 })).toBe(7);
  expect(conditionNeededBars({ kind: "volume_pivot_breakout", period: "D", recentBars: 3, n: 4, streak: 2 })).toBe(8);
  expect(conditionSentence({ kind: "volume_pivot_breakout", period: "D", recentBars: 1, n: 4 })).toBe(
    "일봉 최근 1일 이내 고가가 직전 4일 중 거래량이 가장 많은 봉의 고가를 돌파한 봉이 있다",
  );
  expect(
    conditionSentence({
      kind: "volume_pivot_breakout",
      period: "D",
      recentBars: 3,
      n: 4,
      streak: 2,
      within: 5,
      closeVsPivotMinPct: 0,
      closeVsPivotMaxPct: 8,
    }),
  ).toBe(
    "일봉 최근 3일 이내 고가가 직전 4일 중 거래량이 가장 많은 봉의 고가를 2봉 연속 돌파하고, 첫 돌파는 기준봉 뒤 5봉 안, 종가가 기준봉 고가의 0~8% 위인 봉이 있다",
  );
});
