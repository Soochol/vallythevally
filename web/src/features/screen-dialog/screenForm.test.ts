import { expect, test } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { Screen } from "../../api/generated/Screen";
import type { ConditionKind } from "../../lib/screener";
import {
  addCondition,
  addMaLine,
  changeKind,
  type ConditionDraft,
  type ConditionErrors,
  checkCondition,
  checkDraft,
  draftMinuteBars,
  draftOf,
  editCondition,
  excludesIn,
  KIND_GROUPS,
  kindChoiceOf,
  moveCondition,
  placeCondition,
  removeCondition,
  removeMaLine,
  type ScreenDraft,
  setMinuteBars,
  toggleExclude,
  toggleMarket,
  withScreen,
} from "./screenForm";

const weekly: Screen = {
  id: "s1",
  name: "52주 신고가와 신고거래량",
  markets: [],
  exclude: ["etf", "trading_halted"],
  conditions: [
    { kind: "new_high", period: "W", recentBars: 1, field: "high", n: 52 },
    { kind: "new_high", period: "W", recentBars: 4, field: "volume", n: 52 },
  ],
};
const many = (count: number): Screen[] => Array.from({ length: count }, (_, i) => ({ ...weekly, id: `s${i + 1}` }));
const errorsOf = (draft: ScreenDraft, id = "new", saved: readonly Screen[] = []) => {
  const check = checkDraft(draft, id, saved);
  if (check.ok) throw new Error("검사를 통과하면 안 된다");
  return check.errors;
};
const named = (draft: ScreenDraft): ScreenDraft => ({ ...draft, name: "시험" });
const firstLine = (draft: ScreenDraft): ConditionDraft => draft.conditions[0]!;
const oneLine = (): ScreenDraft => addCondition(draftOf(null));
const lineOf = (condition: Condition): ConditionDraft => firstLine(draftOf({ ...weekly, conditions: [condition] }));
const conditionOf = (line: ConditionDraft): Condition => {
  const row = checkCondition(line);
  if (!row.ok) throw new Error(`검사를 통과해야 한다: ${JSON.stringify(row.errors)}`);
  return row.condition;
};
const errorsIn = (line: ConditionDraft): ConditionErrors => {
  const row = checkCondition(line);
  if (row.ok) throw new Error("조건 검사를 통과하면 안 된다");
  expect(checkDraft(named({ ...draftOf(null), conditions: [line] }), "new", []).ok).toBe(false);
  return row.errors;
};
const asKind = <K extends ConditionKind>(kind: K, period: ConditionDraft["period"] = "D", m = "1") => {
  const line = firstLine(changeKind(oneLine(), 0, kind));
  if (line.kind !== kind) throw new Error("종류가 바뀌어야 한다");
  return { ...line, period, recentBars: m } as Extract<ConditionDraft, { kind: K }>;
};

test("새 조건식은 이름이 비면 이름 칸에 이유를 달고 막는다", () => {
  expect(errorsOf(draftOf(null))).toEqual({ name: "이름을 넣으세요", list: null });
  expect(errorsOf({ ...draftOf(null), name: "   " }).name).toBe("이름을 넣으세요");
});

test("이름은 앞뒤 공백을 빼고 40자까지다", () => {
  expect(errorsOf({ ...draftOf(null), name: "가".repeat(41) }).name).toBe("이름은 40자까지입니다 (지금 41자)");
  const check = checkDraft({ ...draftOf(null), name: `  ${"가".repeat(40)}  ` }, "new", []);
  expect(check.ok && check.screen.name).toBe("가".repeat(40));
});

test("새 조건식은 조건 0줄로 시작해 그대로 저장할 수 있고, 처음 더한 줄은 일봉 고가 200일 신고가, 최근 1일이다", () => {
  expect(draftOf(null).conditions).toEqual([]);
  expect(checkDraft(named(draftOf(null)), "id-1", [])).toEqual({ ok: true, screen: { id: "id-1", name: "시험", markets: [], exclude: [], conditions: [] } });
  const check = checkDraft(named(oneLine()), "id-1", []);
  expect(check.ok && check.screen.conditions).toEqual([{ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 200 }]);
});

test("조건 0줄로 저장한 조건식을 다시 열면 0줄이고, 이름만 바꿔 저장해도 0줄이다", () => {
  const saved: Screen = { id: "s0", name: "코스닥 전체", markets: ["kosdaq"], exclude: ["managed"], conditions: [] };
  expect(draftOf(saved)).toEqual({ name: "코스닥 전체", conditions: [], markets: ["kosdaq"], exclude: ["managed"] });
  expect(checkDraft({ ...draftOf(saved), name: "코스닥 관리 제외" }, "s0", [saved])).toEqual({ ok: true, screen: { ...saved, name: "코스닥 관리 제외" } });
});

test("더한 줄은 윗줄의 봉 주기만 따르고 나머지는 신고가 기본값이다", () => {
  let draft = draftOf({ ...weekly, conditions: [{ kind: "rsi", period: "M", recentBars: 3, length: 9, test: { kind: "range", min: 10, max: 20 } }] });
  draft = addCondition(draft);
  expect(conditionOf(draft.conditions[1]!)).toEqual({ kind: "new_high", period: "M", recentBars: 1, field: "high", n: 200 });
  draft = addCondition(editCondition(draft, { ...draft.conditions[1]!, period: "W" }));
  expect(conditionOf(draft.conditions[2]!)).toEqual({ kind: "new_high", period: "W", recentBars: 1, field: "high", n: 200 });
});

test("시가총액 줄 아래에 더한 줄은 시가총액 줄이 이어 받은 봉 주기를 따른다", () => {
  const draft = addCondition(draftOf({ ...weekly, conditions: [weekly.conditions[0]!, { kind: "market_cap", min: 300_000_000_000, max: null }] }));
  expect(conditionOf(draft.conditions[2]!)).toEqual({ kind: "new_high", period: "W", recentBars: 1, field: "high", n: 200 });
});

test("종류를 바꾸면 봉 주기와 봉 범위는 남고 나머지는 그 종류의 기본값이며, 지표 기본값은 차트와 같다", () => {
  const start = editCondition(oneLine(), { ...firstLine(oneLine()), period: "W", recentBars: "3" });
  const expected: Record<Exclude<ConditionKind, "custom_indicator">, Condition> = {
    new_high: { kind: "new_high", period: "W", recentBars: 3, field: "high", n: 200 },
    new_low: { kind: "new_low", period: "W", recentBars: 3, field: "low", n: 200 },
    value_range: { kind: "value_range", period: "W", recentBars: 3, field: "close", min: 1000, max: null },
    change: { kind: "change", period: "W", recentBars: 3, back: 1, minPct: 5, maxPct: null },
    near_extreme: { kind: "near_extreme", period: "W", recentBars: 3, extreme: "high", n: 200, withinPct: 5 },
    price_compare: { kind: "price_compare", period: "D", recentBars: 1, left: "close", bar: { kind: "same" }, right: "open", test: { kind: "above" } },
    surge: { kind: "surge", period: "W", recentBars: 3, field: "volume", n: 20, times: 3 },
    volume_percent: { kind: "volume_percent", period: "W", recentBars: 3, minPct: 200 },
    volume_pivot_breakout: { kind: "volume_pivot_breakout", period: "W", recentBars: 3, n: 4 },
    ma_position: { kind: "ma_position", period: "W", recentBars: 3, field: "close", method: "sma", length: 20, side: "above" },
    ma_alignment: { kind: "ma_alignment", period: "W", recentBars: 3, method: "sma", lengths: [5, 20, 60, 120], order: "bullish" },
    ma_cross: { kind: "ma_cross", period: "W", recentBars: 3, method: "sma", fast: 5, slow: 20, direction: "up" },
    rsi: { kind: "rsi", period: "W", recentBars: 3, length: 14, test: { kind: "range", min: null, max: 30 } },
    macd: { kind: "macd", period: "W", recentBars: 3, fast: 12, slow: 26, signal: 9, test: { kind: "signal_cross", direction: "up" } },
    stochastic: { kind: "stochastic", period: "W", recentBars: 3, k: 5, d: 3, smooth: 3, test: { kind: "cross", direction: "up" } },
    bollinger: { kind: "bollinger", period: "W", recentBars: 3, length: 20, k: 2, test: { kind: "outside", side: "above" } },
    ichimoku: { kind: "ichimoku", period: "W", recentBars: 3, conversion: 9, base: 26, spanB: 52, displacement: 26, test: { kind: "cloud", side: "above" } },
    market_cap: { kind: "market_cap", min: 300_000_000_000, max: null },
    program_net_buy: { kind: "program_net_buy", days: 5, minMillionWon: 1000, maxMillionWon: null },
    whale_net_buy: { kind: "whale_net_buy", days: 5, minMillionWon: 500, maxMillionWon: null },
    vi_triggered: { kind: "vi_triggered", days: 5, minCount: 1 },
    rank: { kind: "rank", by: "traded_value", within: 50 },
    quote_wall: { kind: "quote_wall", period: "5m", recentBars: 3, side: "ask", basis: "same", test: "fresh_reach", minWallWon: 100_000_000 },
    quote_totals: { kind: "quote_totals", period: "5m", recentBars: 3, mode: "buy_dominant", minRatio: null, minTotalWon: null },
    quote_ratio: { kind: "quote_ratio", period: "5m", recentBars: 3, test: { kind: "range", min: 1.5, max: null }, minTotalWon: null },
  };
  for (const kind of Object.keys(expected) as (keyof typeof expected)[]) {
    const changed = changeKind(start, 0, kind);
    expect(conditionOf(firstLine(changed))).toEqual(expected[kind]);
    const reverted = conditionOf(firstLine(changeKind(changed, 0, "new_high")));
    const expectedReverted =
      kind === "quote_wall" || kind === "quote_totals" || kind === "quote_ratio"
        ? { kind: "new_high", period: "5m", recentBars: 3, field: "high", n: 60 }
        : kind === "price_compare"
          ? { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 200 }
          : expected.new_high;
    expect(reverted).toEqual(expectedReverted);
  }
});

test("같은 종류를 다시 고르면 입력한 값이 그대로다", () => {
  const draft = editCondition(oneLine(), { ...asKind("new_high"), n: "60" });
  expect(changeKind(draft, 0, "new_high")).toEqual(draft);
});

test("신고거래량·신고거래대금을 고르면 일봉·200으로 시작하고 봉 범위는 유지하며, 고친 뒤 같은 항목을 다시 골라도 고친 값이 그대로다", () => {
  const start = editCondition(oneLine(), { ...firstLine(oneLine()), period: "W", recentBars: "3" });
  const volume = changeKind(start, 0, "volume_high");
  expect(conditionOf(firstLine(volume))).toEqual({ kind: "new_high", period: "D", recentBars: 3, field: "volume", n: 200 });
  expect(conditionOf(firstLine(changeKind(start, 0, "traded_value_high")))).toEqual({ kind: "new_high", period: "D", recentBars: 3, field: "traded_value", n: 200 });

  const picked = firstLine(volume);
  if (picked.kind !== "new_high") throw new Error("신고가 계산을 쓰는 줄이어야 한다");
  const edited = editCondition(volume, { ...picked, period: "M", n: "24", recentBars: "6" });
  expect(changeKind(edited, 0, "volume_high")).toEqual(edited);
  expect(kindChoiceOf(firstLine(edited))).toBe("volume_high");
  expect(conditionOf(firstLine(changeKind(edited, 0, "traded_value_high")))).toEqual({ kind: "new_high", period: "D", recentBars: 6, field: "traded_value", n: 200 });
  expect(conditionOf(firstLine(changeKind(edited, 0, "new_high")))).toEqual({ kind: "new_high", period: "M", recentBars: 6, field: "high", n: 200 });
});

test("신고가 값으로 거래량·거래대금을 골라 저장한 줄은 신고거래량·신고거래대금 항목으로 열리고 봉 주기와 N·M이 그대로다", () => {
  const draft = draftOf({ ...weekly, conditions: [weekly.conditions[0]!, weekly.conditions[1]!, { kind: "new_high", period: "M", recentBars: 2, field: "traded_value", n: 12 }] });
  expect(draft.conditions.map(kindChoiceOf)).toEqual(["new_high", "volume_high", "traded_value_high"]);
  expect(draft.conditions.map(conditionOf)).toEqual([weekly.conditions[0], weekly.conditions[1], { kind: "new_high", period: "M", recentBars: 2, field: "traded_value", n: 12 }]);
  expect(checkCondition({ ...draft.conditions[1]!, recentBars: "53" }).ok).toBe(true);
  expect(checkCondition({ ...draft.conditions[2]!, recentBars: "13" }).ok).toBe(true);
});

test("종류 메뉴는 순위, 가격, 거래, 이동평균, 보조지표, 수급·미시, 호가 (분봉), 종목 묶음에 모든 조건을 한 번씩 담는다", () => {
  expect(KIND_GROUPS.map((g) => [g.label, g.kinds])).toEqual([
    ["순위", ["traded_value_rank", "volume_rank", "gain_rank", "loss_rank"]],
    ["가격", ["new_high", "new_low", "value_range", "change", "near_extreme", "price_compare"]],
    ["거래", ["volume_range", "traded_value_range", "volume_high", "volume_pivot_breakout", "traded_value_high", "surge", "volume_percent"]],
    ["이동평균", ["ma_position", "ma_alignment", "ma_cross"]],
    ["보조지표", ["rsi", "macd", "stochastic", "bollinger", "ichimoku"]],
    ["수급·미시", ["program_net_buy", "whale_net_buy", "vi_triggered"]],
    ["호가 (분봉)", ["quote_wall", "quote_totals", "quote_ratio"]],
    ["종목", ["market_cap"]],
  ]);
});

test("수급·미시 조건은 기간 1~60일과 범위·횟수를 검증하고 저장·복원한다", () => {
  expect(errorsIn({ ...asKind("program_net_buy"), days: "0" })).toEqual({ days: "1 이상의 정수를 넣으세요" });
  expect(errorsIn({ ...asKind("program_net_buy"), days: "61" })).toEqual({ days: "60 이하로 넣으세요" });
  expect(errorsIn({ ...asKind("program_net_buy"), minMillionWon: "", maxMillionWon: "" })).toEqual({ minMillionWon: "최소와 최대 가운데 하나는 넣으세요" });
  expect(errorsIn({ ...asKind("whale_net_buy"), minMillionWon: "500", maxMillionWon: "100" })).toEqual({ maxMillionWon: "최소보다 작을 수 없습니다" });
  expect(errorsIn({ ...asKind("vi_triggered"), days: "61", minCount: "0" })).toEqual({ days: "60 이하로 넣으세요", minCount: "1 이상의 정수를 넣으세요" });
  expect(conditionOf({ ...asKind("program_net_buy"), days: "10", minMillionWon: "-200", maxMillionWon: "1500" })).toEqual({
    kind: "program_net_buy",
    days: 10,
    minMillionWon: -200,
    maxMillionWon: 1500,
  });
  const saved: Screen = {
    id: "micro",
    name: "수급",
    markets: [],
    exclude: [],
    conditions: [
      { kind: "program_net_buy", days: 5, minMillionWon: 1000, maxMillionWon: null },
      { kind: "whale_net_buy", days: 3, minMillionWon: -500, maxMillionWon: 2000 },
      { kind: "vi_triggered", days: 20, minCount: 2 },
    ],
  };
  expect(draftOf(saved).conditions.map(conditionOf)).toEqual(saved.conditions);
});

test("▲▼는 이웃한 줄과 자리를 바꾸고, 첫 줄 위와 끝 줄 아래로는 가지 않는다", () => {
  let draft = draftOf({ ...weekly, conditions: [weekly.conditions[0]!, { kind: "market_cap", min: 1, max: null }, weekly.conditions[1]!] });
  const kinds = (d: ScreenDraft) => d.conditions.map((c) => `${c.kind}:${c.key}`);
  expect(kinds(draft)).toEqual(["new_high:0", "market_cap:1", "new_high:2"]);
  draft = moveCondition(draft, 2, -1);
  expect(kinds(draft)).toEqual(["new_high:0", "new_high:2", "market_cap:1"]);
  draft = moveCondition(draft, 0, 1);
  expect(kinds(draft)).toEqual(["new_high:2", "new_high:0", "market_cap:1"]);
  expect(moveCondition(draft, 2, -1)).toEqual(draft);
  expect(moveCondition(draft, 1, 1)).toEqual(draft);
  const check = checkDraft(draft, weekly.id, [weekly]);
  expect(check.ok && check.screen.conditions).toEqual([weekly.conditions[1], weekly.conditions[0], { kind: "market_cap", min: 1, max: null }]);
});

test("범위 끝은 N보다 커도 유효하다", () => {
  expect(checkCondition({ ...asKind("new_high"), n: "200", recentBars: "201" }).ok).toBe(true);
  expect(checkCondition({ ...asKind("new_high", "W"), n: "52", recentBars: "53" }).ok).toBe(true);
  expect(checkCondition({ ...asKind("new_low", "M"), n: "12", recentBars: "13" }).ok).toBe(true);
  expect(conditionOf({ ...asKind("new_low"), n: "200", recentBars: "200" })).toMatchObject({ n: 200, recentBars: 200 });
});

test("N, M, 비교 봉 수는 1 이상의 정수여야 하고, u32 끝까지 받는다", () => {
  for (const bad of ["", "0", "1.5", "-3", "abc", "2e3", "1,00"]) {
    expect(errorsIn({ ...asKind("new_high"), n: bad })).toEqual({ n: "1 이상의 정수를 넣으세요" });
    expect(errorsIn({ ...asKind("near_extreme"), recentBars: bad })).toEqual({ recentBars: "1 이상의 정수를 넣으세요" });
    expect(errorsIn({ ...asKind("change"), back: bad })).toEqual({ back: "1 이상의 정수를 넣으세요" });
  }
  expect(errorsIn({ ...asKind("surge"), n: "4294967296" })).toEqual({ n: "4,294,967,295 이하로 넣으세요" });
  expect(conditionOf({ ...asKind("new_high"), n: " 4294967295 ", recentBars: "1000" })).toEqual({ kind: "new_high", period: "D", recentBars: 1000, field: "high", n: 4_294_967_295 });
});

test("지표 기간은 차트 지표처럼 1~65,535의 정수다", () => {
  expect(errorsIn({ ...asKind("ma_position"), length: "65536" })).toEqual({ length: "65,535 이하로 넣으세요" });
  expect(errorsIn({ ...asKind("rsi"), length: "0" })).toEqual({ length: "1 이상의 정수를 넣으세요" });
  expect(errorsIn({ ...asKind("stochastic"), k: "", d: "2.5", smooth: "70000" })).toEqual({ k: "1 이상의 정수를 넣으세요", d: "1 이상의 정수를 넣으세요", smooth: "65,535 이하로 넣으세요" });
  expect(errorsIn({ ...asKind("ichimoku"), conversion: "0", base: "x", spanB: "65536", displacement: "" })).toEqual({
    conversion: "1 이상의 정수를 넣으세요",
    base: "1 이상의 정수를 넣으세요",
    spanB: "65,535 이하로 넣으세요",
    displacement: "1 이상의 정수를 넣으세요",
  });
  expect(errorsIn({ ...asKind("macd"), signal: "0" })).toEqual({ signal: "1 이상의 정수를 넣으세요" });
  expect(conditionOf({ ...asKind("ma_position"), length: "65535" })).toMatchObject({ length: 65_535 });
});

test("MACD와 이평 교차는 짧은 쪽이 긴 쪽보다 짧아야 하고, 종가와의 교차는 짧은 쪽을 따지지 않는다", () => {
  expect(errorsIn({ ...asKind("macd"), fast: "26", slow: "26" })).toEqual({ fast: "느린 기간 26일보다 짧아야 합니다" });
  expect(errorsIn({ ...asKind("ma_cross", "W"), fast: "60", slow: "20" })).toEqual({ fast: "긴 이평 20주보다 짧아야 합니다" });
  const close = { ...asKind("ma_cross"), fastLine: "close", fast: "60", slow: "20" } as const;
  expect(conditionOf(close)).toEqual({ kind: "ma_cross", period: "D", recentBars: 1, method: "sma", fast: null, slow: 20, direction: "up" });
  expect(conditionOf({ ...close, fastLine: "ma", fast: "5" })).toMatchObject({ fast: 5, slow: 20 });
});

test("이평 배열은 짧은 것부터 커지는 순서로 겹치지 않아야 하고, 2~5개다", () => {
  const line = asKind("ma_alignment");
  expect(errorsIn({ ...line, lengths: ["5", "20", "20", "120"] })).toEqual({ "lengths.2": "앞 이평 20일보다 길어야 합니다" });
  expect(errorsIn({ ...line, lengths: ["60", "20"] })).toEqual({ "lengths.1": "앞 이평 60일보다 길어야 합니다" });
  expect(errorsIn({ ...line, lengths: ["5", "", "60"] })).toEqual({ "lengths.1": "1 이상의 정수를 넣으세요" });
  let grown = addMaLine(line);
  expect(grown.lengths).toEqual(["5", "20", "60", "120", "240"]);
  expect(addMaLine(grown)).toEqual(grown);
  grown = removeMaLine(removeMaLine(removeMaLine(grown)));
  expect(grown.lengths).toEqual(["5", "20"]);
  expect(removeMaLine(grown)).toEqual(grown);
  expect(conditionOf(grown)).toMatchObject({ lengths: [5, 20] });
});

test("범위는 한 끝 이상이 있어야 하고, 두 끝이 있으면 최소가 최대 이하다", () => {
  expect(errorsIn({ ...asKind("value_range"), min: " ", max: "" })).toEqual({ min: "최소와 최대 가운데 하나는 넣으세요" });
  expect(errorsIn({ ...asKind("change"), minPct: "10", maxPct: "5" })).toEqual({ maxPct: "최소보다 작을 수 없습니다" });
  expect(errorsIn({ ...asKind("market_cap"), min: "", max: "" })).toEqual({ min: "최소와 최대 가운데 하나는 넣으세요" });
  expect(errorsIn({ ...asKind("rsi"), min: "70", max: "30" })).toEqual({ max: "최소보다 작을 수 없습니다" });
  expect(conditionOf({ ...asKind("value_range"), field: "close", min: "1000", max: "1000" })).toMatchObject({ min: 1000, max: 1000 });
  expect(conditionOf({ ...asKind("change"), minPct: "", maxPct: "-3" })).toMatchObject({ minPct: null, maxPct: -3 });
});

test("값 범위와 시가총액은 0 이상, 등락률은 음수도 받는다", () => {
  expect(errorsIn({ ...asKind("value_range"), field: "close", min: "-1" })).toEqual({ min: "0 이상의 수를 넣으세요" });
  expect(errorsIn({ ...asKind("market_cap"), min: "", max: "-0.5" })).toEqual({ max: "0 이상의 수를 넣으세요" });
  expect(errorsIn({ ...asKind("value_range"), min: "1e3" })).toEqual({ min: "숫자를 넣으세요" });
  expect(conditionOf({ ...asKind("change"), minPct: "−10.5", maxPct: "+3" })).toMatchObject({ minPct: -10.5, maxPct: 3 });
  expect(conditionOf({ ...asKind("value_range"), field: "volume", min: "0", max: "1,000,000" })).toMatchObject({ min: 0, max: 1_000_000 });
});

test("거리, RSI·%K 범위, 돌파 값은 0~100이고, 배수와 볼린저 표준편차 배수는 0보다 크다", () => {
  expect(errorsIn({ ...asKind("near_extreme"), withinPct: "100.5" })).toEqual({ withinPct: "0~100 사이의 수를 넣으세요" });
  expect(conditionOf({ ...asKind("near_extreme"), withinPct: "0" })).toMatchObject({ withinPct: 0 });
  expect(errorsIn({ ...asKind("rsi"), min: "-1", max: "101" })).toEqual({ min: "0~100 사이의 수를 넣으세요", max: "0~100 사이의 수를 넣으세요" });
  expect(errorsIn({ ...asKind("rsi"), test: "breakout", value: "120" })).toEqual({ value: "0~100 사이의 수를 넣으세요" });
  expect(errorsIn({ ...asKind("stochastic"), test: "range", min: "", max: "100.1" })).toEqual({ max: "0~100 사이의 수를 넣으세요" });
  expect(errorsIn({ ...asKind("surge"), times: "0" })).toEqual({ times: "0보다 큰 수를 넣으세요" });
  expect(errorsIn({ ...asKind("volume_percent"), minPct: "" })).toEqual({ minPct: "숫자를 넣으세요" });
  expect(errorsIn({ ...asKind("volume_percent"), minPct: "0" })).toEqual({ minPct: "0보다 큰 수를 넣으세요" });
  expect(errorsIn({ ...asKind("volume_percent"), minPct: "-10" })).toEqual({ minPct: "0보다 큰 수를 넣으세요" });
  expect(conditionOf({ ...asKind("volume_percent"), minPct: "0.5" })).toMatchObject({ minPct: 0.5 });
  expect(errorsIn({ ...asKind("volume_pivot_breakout"), n: "" })).toEqual({ n: "1 이상의 정수를 넣으세요" });
  expect(errorsIn({ ...asKind("volume_pivot_breakout"), n: "0" })).toEqual({ n: "1 이상의 정수를 넣으세요" });
  expect(errorsIn({ ...asKind("volume_pivot_breakout"), n: "2.5" })).toEqual({ n: "1 이상의 정수를 넣으세요" });
  expect(conditionOf({ ...asKind("volume_pivot_breakout"), n: "1" })).toMatchObject({ kind: "volume_pivot_breakout", n: 1 });
  expect(errorsIn({ ...asKind("bollinger"), k: "" })).toEqual({ k: "숫자를 넣으세요" });
  expect(errorsIn({ ...asKind("bollinger"), k: "-2" })).toEqual({ k: "0보다 큰 수를 넣으세요" });
  expect(conditionOf({ ...asKind("bollinger"), k: "0.5" })).toMatchObject({ k: 0.5 });
});

test("판정을 고르면 그 판정의 값만 보내고, 다른 판정의 칸에 넣던 값은 남는다", () => {
  const rsi = { ...asKind("rsi", "W", "2"), min: "10", max: "20", value: "50", direction: "down" } as const;
  expect(conditionOf({ ...rsi, test: "breakout" })).toEqual({ kind: "rsi", period: "W", recentBars: 2, length: 14, test: { kind: "breakout", value: 50, direction: "down" } });
  expect(conditionOf({ ...rsi, test: "range", value: "abc" })).toEqual({ kind: "rsi", period: "W", recentBars: 2, length: 14, test: { kind: "range", min: 10, max: 20 } });
  const macd = { ...asKind("macd"), side: "below", direction: "down" } as const;
  expect(conditionOf({ ...macd, test: "vs_signal" })).toMatchObject({ test: { kind: "vs_signal", side: "below" } });
  expect(conditionOf({ ...macd, test: "zero_breakout" })).toMatchObject({ test: { kind: "zero_breakout", direction: "down" } });
  const bollinger = { ...asKind("bollinger"), band: "lower", direction: "down" } as const;
  expect(conditionOf({ ...bollinger, test: "cross" })).toMatchObject({ test: { kind: "cross", band: "lower", direction: "down" } });
  expect(conditionOf({ ...asKind("ichimoku"), test: "cross", direction: "down" })).toMatchObject({ test: { kind: "cross", direction: "down" } });
});

test("거래대금과 시가총액은 억 원으로 보이고 원으로 보낸다", () => {
  const traded = lineOf({ kind: "value_range", period: "D", recentBars: 1, field: "traded_value", min: 10_000_000_000, max: 12_345_678_901 });
  expect(traded).toMatchObject({ min: "100", max: "123.45678901" });
  const cap = lineOf({ kind: "market_cap", min: 50_000_000, max: 3_000_000_000_000 });
  expect(cap).toMatchObject({ min: "0.5", max: "30000" });
  expect(conditionOf({ ...asKind("market_cap"), min: "0.00000001", max: "3,000" })).toEqual({ kind: "market_cap", min: 1, max: 300_000_000_000 });
  expect(conditionOf({ ...asKind("value_range"), field: "traded_value", min: "1.5", max: "" })).toMatchObject({ field: "traded_value", min: 150_000_000, max: null });
  expect(conditionOf({ ...asKind("value_range"), field: "close", min: "1.5", max: "" })).toMatchObject({ field: "close", min: 1.5 });
});

const everyKind: Screen = {
  id: "every",
  name: "열다섯 가지",
  markets: ["kosdaq"],
  exclude: ["spac"],
  conditions: [
    { kind: "market_cap", min: 123_456_789, max: null },
    { kind: "new_low", period: "M", recentBars: 2, field: "traded_value", n: 36 },
    { kind: "value_range", period: "W", recentBars: 1, field: "traded_value", min: 1.5, max: 98_765_432_101.25 },
    { kind: "change", period: "D", recentBars: 3, back: 20, minPct: -12.75, maxPct: 0.001 },
    { kind: "near_extreme", period: "M", recentBars: 1, extreme: "low", n: 120, withinPct: 7.5 },
    { kind: "surge", period: "D", recentBars: 1, field: "traded_value", n: 60, times: 2.25 },
    { kind: "ma_position", period: "W", recentBars: 4, field: "open", method: "ema", length: 33, side: "below" },
    { kind: "ma_alignment", period: "D", recentBars: 1, method: "ema", lengths: [3, 8, 21, 55, 144], order: "bearish" },
    { kind: "ma_cross", period: "M", recentBars: 2, method: "sma", fast: null, slow: 10, direction: "down" },
    { kind: "rsi", period: "D", recentBars: 5, length: 21, test: { kind: "breakout", value: 72.5, direction: "down" } },
  ],
};
const everyIndicator: Screen = {
  id: "indicators",
  name: "보조지표",
  markets: ["kosdaq", "kospi"],
  exclude: [],
  conditions: [
    { kind: "macd", period: "W", recentBars: 1, fast: 8, slow: 17, signal: 5, test: { kind: "vs_signal", side: "below" } },
    { kind: "stochastic", period: "D", recentBars: 2, k: 14, d: 5, smooth: 5, test: { kind: "range", min: 80, max: null } },
    { kind: "bollinger", period: "M", recentBars: 1, length: 30, k: 2.5, test: { kind: "cross", band: "lower", direction: "up" } },
    { kind: "ichimoku", period: "W", recentBars: 3, conversion: 7, base: 22, spanB: 44, displacement: 22, test: { kind: "cross", direction: "down" } },
    { kind: "rsi", period: "M", recentBars: 1, length: 14, test: { kind: "range", min: null, max: 30 } },
    { kind: "macd", period: "D", recentBars: 1, fast: 12, slow: 26, signal: 9, test: { kind: "zero_breakout", direction: "up" } },
    { kind: "stochastic", period: "W", recentBars: 1, k: 5, d: 3, smooth: 3, test: { kind: "cross", direction: "down" } },
    { kind: "bollinger", period: "D", recentBars: 1, length: 20, k: 2, test: { kind: "outside", side: "above" } },
    { kind: "ichimoku", period: "D", recentBars: 1, conversion: 9, base: 26, spanB: 52, displacement: 26, test: { kind: "cloud", side: "below" } },
    { kind: "new_high", period: "W", recentBars: 1, field: "close", n: 520 },
  ],
};
const volumePivotScreen: Screen = {
  id: "volume-pivot",
  name: "거래량 기준봉 고가 돌파",
  markets: [],
  exclude: [],
  conditions: [
    { kind: "volume_pivot_breakout", period: "D", recentBars: 1, n: 4 },
    { kind: "volume_pivot_breakout", period: "W", recentBars: 6, n: 1 },
  ],
};
const volumePercentScreen: Screen = {
  id: "volume-percent",
  name: "거래량 %",
  markets: ["kospi"],
  exclude: ["etf"],
  conditions: [
    { kind: "volume_percent", period: "D", recentBars: 1, minPct: 200 },
    { kind: "volume_percent", period: "W", recentBars: 3, minPct: 150.5 },
  ],
};

test("저장한 조건식을 고치지 않고 다시 저장하면 줄 종류·순서·봉 주기·값과 필드 순서까지 같은 조건식이다", () => {
  for (const screen of [weekly, everyKind, everyIndicator, volumePercentScreen, volumePivotScreen]) {
    const check = checkDraft(draftOf(screen), screen.id, [screen]);
    expect(check).toEqual({ ok: true, screen });
    expect(check.ok && JSON.stringify(check.screen)).toBe(JSON.stringify(screen));
  }
});

test("16가지 종류와 줄마다 다른 봉 주기가 섞인 조건식도 이름만 바꿔 저장할 수 있다", () => {
  for (const screen of [everyKind, everyIndicator, volumePercentScreen]) {
    const check = checkDraft({ ...draftOf(screen), name: "이름만 바꿈" }, screen.id, [weekly, everyKind, everyIndicator, volumePercentScreen]);
    expect(check).toEqual({ ok: true, screen: { ...screen, name: "이름만 바꿈" } });
  }
  expect(new Set([...everyKind.conditions, ...everyIndicator.conditions, ...volumePercentScreen.conditions].map((c) => c.kind)).size).toBe(16);
});

test("검사를 통과하면 서버가 돌려주는 필드 순서의 조건식이 된다", () => {
  let draft: ScreenDraft = { ...oneLine(), name: " 고가와 거래량 " };
  draft = toggleExclude(toggleExclude(draft, "trading_halted"), "etf");
  draft = toggleMarket(draft, "kosdaq");
  draft = addCondition(editCondition(draft, { ...firstLine(draft), period: "W" }));
  draft = editCondition(draft, { ...asKind("new_high", "W", "4"), key: draft.conditions[1]!.key, field: "volume" });
  const check = checkDraft(draft, "id-1", []);
  expect(check.ok && JSON.stringify(check.screen)).toBe(
    '{"id":"id-1","name":"고가와 거래량","markets":["kosdaq"],"exclude":["etf","trading_halted"],' +
      '"conditions":[{"kind":"new_high","period":"W","recentBars":1,"field":"high","n":200},{"kind":"new_high","period":"W","recentBars":4,"field":"volume","n":200}]}',
  );
});

test("시장 칩은 고른 시장만 남기고, 다시 누르면 풀리며, 아무것도 고르지 않으면 빈 목록이다", () => {
  const none = draftOf(null);
  expect(none.markets).toEqual([]);
  const both = toggleMarket(toggleMarket(none, "kosdaq"), "kospi");
  expect(both.markets).toEqual(["kospi", "kosdaq"]);
  expect(toggleMarket(both, "kospi").markets).toEqual(["kosdaq"]);
  expect(toggleMarket(toggleMarket(both, "kospi"), "kosdaq").markets).toEqual([]);
  const check = checkDraft(named(toggleMarket(none, "kospi")), "new", []);
  expect(check.ok && check.screen.markets).toEqual(["kospi"]);
});

test("조건식이 50개면 새로 만들 수 없지만 있던 것은 고칠 수 있다", () => {
  const full = many(50);
  expect(errorsOf({ ...draftOf(null), name: "하나 더" }, "new", full).list).toBe("조건식은 50개까지 저장할 수 있습니다. 하나를 지운 뒤 만드세요.");
  expect(checkDraft(draftOf(full[7]!), full[7]!.id, full).ok).toBe(true);
  expect(checkDraft({ ...draftOf(null), name: "마흔아홉 번째 뒤" }, "new", many(49)).ok).toBe(true);
});

test("조건 줄은 마지막 줄까지 뺄 수 있고, 빈 조건식에 다시 더할 수 있으며, 10줄 넘게 더할 수는 없다", () => {
  const one = oneLine();
  const none = removeCondition(one, firstLine(one).key);
  expect(none.conditions).toEqual([]);
  expect(conditionOf(firstLine(addCondition(none)))).toEqual({ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 200 });
  let draft = none;
  for (let i = 0; i < 12; i++) draft = addCondition(draft);
  expect(draft.conditions).toHaveLength(10);
  expect(new Set(draft.conditions.map((c) => c.key)).size).toBe(10);
  const second = draft.conditions[1]!.key;
  expect(removeCondition(draft, second).conditions.map((c) => c.key)).not.toContain(second);
});

test("제외 칩은 종류 일곱과 상태 일곱으로 나뉘고, 한 번 더 누르면 풀린다", () => {
  expect(excludesIn("kind")).toEqual(["etf", "preferred", "reit", "spac", "etn", "infrastructure", "mutual_fund"]);
  expect(excludesIn("status")).toEqual([
    "managed",
    "investment_caution_alert",
    "investment_warning",
    "investment_danger",
    "investment_caution",
    "short_term_overheated",
    "trading_halted",
  ]);
  const draft = toggleExclude(toggleExclude(draftOf(null), "spac"), "spac");
  expect(draft.exclude).toEqual([]);
});

test("저장할 목록에서 고친 조건식은 제자리에서 바뀌고 새 조건식은 끝에 붙는다", () => {
  const [a, b, c] = many(3) as [Screen, Screen, Screen];
  const renamed = { ...b, name: "새 이름" };
  expect(withScreen([a, b, c], renamed)).toEqual([a, renamed, c]);
  const fresh = { ...a, id: "s9" };
  expect(withScreen([a, b], fresh)).toEqual([a, b, fresh]);
});

test("모든 봉 조건의 최근 기간은 양의 정수이며 끝+1 상한까지 보존한다", () => {
  for (const kind of ["new_high", "new_low", "value_range", "change", "near_extreme", "surge", "volume_percent", "volume_pivot_breakout", "ma_position", "ma_alignment", "ma_cross", "rsi", "macd", "stochastic", "bollinger", "ichimoku"] as const) {
    for (const recentBars of [1, 100, 260, 4_294_967_296]) {
      const checked = conditionOf({ ...asKind(kind), recentBars: String(recentBars) });
      expect(checked).toMatchObject({ recentBars });
      expect(conditionOf(lineOf(checked))).toEqual(checked);
    }
    for (const bad of ["", "0", "-1", "0.5", "4294967297"]) expect(checkCondition({ ...asKind(kind), recentBars: bad }).ok).toBe(false);
  }
  const start = editCondition(oneLine(), { ...firstLine(oneLine()), recentBars: "260" });
  for (const choice of ["volume_high", "traded_value_high", "rsi", "market_cap"] as const) {
    const changed = changeKind(start, 0, choice);
    expect(conditionOf(firstLine(changeKind(changed, 0, "new_low")))).toMatchObject({ recentBars: 260 });
  }
});

test("드래그 순서 변경은 양방향·자기 자신·없는 행을 안전하게 처리한다", () => {
  let draft = addCondition(addCondition(addCondition({ name: "a", markets: [], exclude: [], conditions: [] })));
  draft = placeCondition(draft, 0, { kind: "line", key: 2 });
  expect(draft.conditions.map((c) => c.key)).toEqual([1, 2, 0]);
  draft = placeCondition(draft, 0, { kind: "line", key: 1 });
  expect(draft.conditions.map((c) => c.key)).toEqual([0, 1, 2]);
  expect(placeCondition(draft, 0, { kind: "line", key: 0 })).toBe(draft);
  expect(placeCondition(draft, 9, { kind: "line", key: 0 })).toBe(draft);
});

test("분봉 조건은 보관 봉 수 상한을 넘으면 차단하고, 분봉 기준 옵션과 기본 주기를 유지한다", () => {
  const minuteDraft = addCondition(draftOf(null), "5m");
  expect(conditionOf(minuteDraft.conditions[0]!)).toEqual({ kind: "new_high", period: "5m", recentBars: 1, field: "high", n: 60 });

  const tradeHighOnMinute = changeKind(minuteDraft, 0, "volume_high");
  expect(conditionOf(tradeHighOnMinute.conditions[0]!)).toEqual({ kind: "new_high", period: "5m", recentBars: 1, field: "volume", n: 60 });

  const lineOf = (period: "1m" | "5m", n: string, recentBars: string) => {
    const line = { ...minuteDraft.conditions[0]!, period, n, recentBars };
    return line;
  };
  expect(errorsIn(lineOf("5m", "770", "2"))).toEqual({ n: "5분봉에서는 769보다 크게 할 수 없습니다" });
  expect(checkCondition(lineOf("5m", "769", "2")).ok).toBe(true);
  expect(errorsIn(lineOf("1m", "1000", "1"))).toEqual({ n: "1분봉에서는 762보다 크게 할 수 없습니다" });
  expect(errorsIn(lineOf("5m", "60", "900"))).toEqual({ recentBars: "5분봉에서는 711보다 크게 할 수 없습니다" });
  expect(checkCondition(lineOf("5m", "60", "711")).ok).toBe(true);
  expect(errorsIn(lineOf("5m", "900", "900"))).toEqual({ n: "5분봉에서는 770보다 크게 할 수 없습니다" });

  const withCurrent = setMinuteBars(named(minuteDraft), "current");
  expect(draftMinuteBars(withCurrent)).toBe("current");
  const checkedCurrent = checkDraft(withCurrent, "m1", []);
  expect(checkedCurrent.ok && checkedCurrent.screen.minuteBars).toBe("current");
  if (checkedCurrent.ok) expect(draftOf(checkedCurrent.screen).minuteBars).toBe("current");

  const backConfirmed = setMinuteBars(withCurrent, "confirmed");
  expect(draftMinuteBars(backConfirmed)).toBe("confirmed");
  const checkedConfirmed = checkDraft(backConfirmed, "m1", []);
  expect(checkedConfirmed.ok && checkedConfirmed.screen.minuteBars).toBeUndefined();
});

test("분봉 조건을 모두 일봉·비봉 조건으로 되돌리거나 지우면 minuteBars가 초기화된다", () => {
  const dailyScreen: Screen = {
    id: "d1",
    name: "일봉 신고가",
    markets: [],
    exclude: [],
    conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 200 }],
  };
  const initial = draftOf(dailyScreen);
  const asMinute = editCondition(initial, { ...initial.conditions[0]!, period: "5m" });
  const withCurrent = setMinuteBars(asMinute, "current");
  expect(withCurrent.minuteBars).toBe("current");

  const revertedToDaily = editCondition(withCurrent, { ...withCurrent.conditions[0]!, period: "D" });
  expect(revertedToDaily.minuteBars).toBeUndefined();
  expect(JSON.stringify(revertedToDaily)).toBe(JSON.stringify(initial));
  const checkedReverted = checkDraft(revertedToDaily, "d1", []);
  expect(checkedReverted.ok && checkedReverted.screen.minuteBars).toBeUndefined();

  const removed = removeCondition(withCurrent, withCurrent.conditions[0]!.key);
  expect(removed.minuteBars).toBeUndefined();

  const changedToCap = changeKind(withCurrent, withCurrent.conditions[0]!.key, "market_cap");
  expect(changedToCap.minuteBars).toBeUndefined();

  const leakedSaved: Screen = { ...dailyScreen, minuteBars: "current" };
  expect(draftOf(leakedSaved).minuteBars).toBeUndefined();
  const checkedLeaked = checkDraft({ ...initial, minuteBars: "current" }, "d1", []);
  expect(checkedLeaked.ok && checkedLeaked.screen.minuteBars).toBeUndefined();
});

test("호가벽 도달과 호가 총잔량 우위는 분봉으로 자동 전환되고 필터 ON/OFF·검증·복원을 지원한다", () => {
  const wallDraft = changeKind(oneLine(), 0, "quote_wall");
  const wallLine = firstLine(wallDraft);
  expect(wallLine.period).toBe("5m");
  expect(conditionOf(wallLine)).toEqual({
    kind: "quote_wall",
    period: "5m",
    recentBars: 1,
    side: "ask",
    basis: "same",
    test: "fresh_reach",
    minWallWon: 100_000_000,
  });
  expect(errorsIn({ ...wallLine, period: "D" })).toEqual({ period: "분봉 주기에서만 쓸 수 있습니다" });
  if (wallLine.kind !== "quote_wall") throw new Error("quote_wall이어야 한다");
  expect(errorsIn({ ...wallLine, minWallEok: "0" })).toEqual({ minWallEok: "0보다 큰 수를 넣으세요" });
  expect(conditionOf({ ...wallLine, minWallEnabled: false, minWallEok: "0" })).toMatchObject({ minWallWon: null });

  const totalsDraft = changeKind(oneLine(), 0, "quote_totals");
  const totalsLine = firstLine(totalsDraft);
  expect(totalsLine.period).toBe("5m");
  expect(conditionOf(totalsLine)).toEqual({
    kind: "quote_totals",
    period: "5m",
    recentBars: 1,
    mode: "buy_dominant",
    minRatio: null,
    minTotalWon: null,
  });
  if (totalsLine.kind !== "quote_totals") throw new Error("quote_totals여야 한다");
  expect(errorsIn({ ...totalsLine, period: "W" })).toEqual({ period: "분봉 주기에서만 쓸 수 있습니다" });
  expect(errorsIn({ ...totalsLine, minRatioEnabled: true, minRatio: "0.8" })).toEqual({ minRatio: "1 이상의 수를 넣으세요" });
  expect(errorsIn({ ...totalsLine, minTotalEnabled: true, minTotalEok: "0" })).toEqual({ minTotalEok: "0보다 큰 수를 넣으세요" });

  const ratioDraft = changeKind(oneLine(), 0, "quote_ratio");
  const ratioLine = firstLine(ratioDraft);
  expect(ratioLine.period).toBe("5m");
  expect(conditionOf(ratioLine)).toEqual({
    kind: "quote_ratio",
    period: "5m",
    recentBars: 1,
    test: { kind: "range", min: 1.5, max: null },
    minTotalWon: null,
  });
  if (ratioLine.kind !== "quote_ratio") throw new Error("quote_ratio여야 한다");
  expect(errorsIn({ ...ratioLine, period: "D" })).toEqual({ period: "분봉 주기에서만 쓸 수 있습니다" });
  expect(errorsIn({ ...ratioLine, min: "", max: "" })).toEqual({ min: "최소와 최대 가운데 하나는 넣으세요" });
  expect(errorsIn({ ...ratioLine, min: "0", max: "" })).toEqual({ min: "0보다 큰 수를 넣으세요" });
  expect(errorsIn({ ...ratioLine, min: "2", max: "1" })).toEqual({ max: "최소보다 작을 수 없습니다" });
  expect(errorsIn({ ...ratioLine, test: "breakout", value: "0" })).toEqual({ value: "0보다 큰 수를 넣으세요" });
  expect(errorsIn({ ...ratioLine, test: "breakout", value: "-1" })).toEqual({ value: "0보다 큰 수를 넣으세요" });
  expect(errorsIn({ ...ratioLine, minTotalEnabled: true, minTotalEok: "0" })).toEqual({ minTotalEok: "0보다 큰 수를 넣으세요" });
  expect(conditionOf({ ...ratioLine, minTotalEnabled: false, minTotalEok: "0" })).toMatchObject({ minTotalWon: null });

  const saved: Screen = {
    id: "quote-saved",
    name: "호가 조건",
    markets: [],
    exclude: [],
    conditions: [
      { kind: "quote_wall", period: "15m", recentBars: 2, side: "bid", basis: "previous", test: "break", minWallWon: 300_000_000 },
      { kind: "quote_totals", period: "5m", recentBars: 1, mode: "to_buy", minRatio: 1.5, minTotalWon: 1_000_000_000 },
      { kind: "quote_ratio", period: "5m", recentBars: 2, test: { kind: "range", min: 1.2, max: 3 }, minTotalWon: 1_000_000_000 },
      { kind: "quote_ratio", period: "3m", recentBars: 1, test: { kind: "breakout", value: 1, direction: "down" }, minTotalWon: null },
    ],
  };
  expect(draftOf(saved).conditions.map(conditionOf)).toEqual(saved.conditions);
});

test("호가비 연속 유지 옵션은 기본 꺼짐·주기별 당일 상한·비활성 무시·보관 봉 수·왕복 저장을 검증한다", () => {
  const ratioLine = firstLine(changeKind(oneLine(), 0, "quote_ratio"));
  if (ratioLine.kind !== "quote_ratio") throw new Error("quote_ratio여야 한다");
  expect(ratioLine.streakEnabled).toBe(false);
  expect(ratioLine.streak).toBe("3");

  const defaultCond = conditionOf(ratioLine);
  expect(defaultCond).toEqual({
    kind: "quote_ratio",
    period: "5m",
    recentBars: 1,
    test: { kind: "range", min: 1.5, max: null },
    minTotalWon: null,
  });
  expect(Object.hasOwn(defaultCond, "streak")).toBe(false);

  expect(conditionOf({ ...ratioLine, streakEnabled: true })).toEqual({
    kind: "quote_ratio",
    period: "5m",
    recentBars: 1,
    test: { kind: "range", min: 1.5, max: null },
    minTotalWon: null,
    streak: 3,
  });
  expect(conditionOf({ ...ratioLine, test: "breakout", streakEnabled: true })).toEqual({
    kind: "quote_ratio",
    period: "5m",
    recentBars: 1,
    test: { kind: "breakout", value: 1, direction: "down" },
    minTotalWon: null,
    streak: 3,
  });

  for (const bad of ["0", "-1", "", "1.5"]) {
    expect(errorsIn({ ...ratioLine, streakEnabled: true, streak: bad }), bad).toEqual({
      streak: "1 이상의 정수를 넣으세요",
    });
  }

  const periodMaxes = [
    ["1m", 381],
    ["3m", 128],
    ["5m", 77],
    ["10m", 39],
    ["15m", 27],
    ["30m", 14],
    ["60m", 7],
  ] as const;
  for (const [period, max] of periodMaxes) {
    expect(conditionOf({ ...ratioLine, period, streakEnabled: true, streak: "1" })).toMatchObject({ period, streak: 1 });
    expect(conditionOf({ ...ratioLine, period, streakEnabled: true, streak: String(max) })).toMatchObject({ period, streak: max });
    expect(errorsIn({ ...ratioLine, period, streakEnabled: true, streak: String(max + 1) }), period).toEqual({
      streak: `${max.toLocaleString("ko-KR")} 이하로 넣으세요`,
    });
  }

  const disabledWithBad = conditionOf({ ...ratioLine, streakEnabled: false, streak: "0" });
  expect(Object.hasOwn(disabledWithBad, "streak")).toBe(false);

  const saved: Screen = {
    id: "qr-streak",
    name: "호가비 연속",
    markets: [],
    exclude: [],
    conditions: [
      { kind: "quote_ratio", period: "5m", recentBars: 2, test: { kind: "range", min: 1.5, max: null }, minTotalWon: null, streak: 3 },
      { kind: "quote_ratio", period: "3m", recentBars: 1, test: { kind: "breakout", value: 1, direction: "up" }, minTotalWon: 500_000_000, streak: 5 },
      { kind: "quote_ratio", period: "5m", recentBars: 1, test: { kind: "range", min: 1.2, max: 3 }, minTotalWon: null },
    ],
  };
  const roundTrip = checkDraft(draftOf(saved), saved.id, [saved]);
  expect(roundTrip).toEqual({ ok: true, screen: saved });
  expect(roundTrip.ok && JSON.stringify(roundTrip.screen)).toBe(JSON.stringify(saved));
  if (roundTrip.ok) {
    expect(Object.hasOwn(roundTrip.screen.conditions[2]!, "streak")).toBe(false);
  }

  const maxRetentionOk = { ...ratioLine, period: "1m" as const, test: "breakout" as const, streakEnabled: true, streak: "381", recentBars: "381" };
  expect(checkCondition(maxRetentionOk).ok).toBe(true);

  const overRetention = { ...maxRetentionOk, recentBars: "382" };
  expect(errorsIn(overRetention)).toEqual({
    recentBars: "1분봉에서는 381보다 크게 할 수 없습니다",
  });
});

const RANK_BYS = [
  ["traded_value_rank", "traded_value"],
  ["volume_rank", "volume"],
  ["gain_rank", "gain"],
  ["loss_rank", "loss"],
] as const;

test("순위 네 종류는 종류 목록 맨 위 묶음이고, 고르면 50위 안 줄이 봉 주기와 최근 기간 없이 만들어진다", () => {
  expect(KIND_GROUPS[0]).toEqual({ label: "순위", kinds: RANK_BYS.map(([choice]) => choice) });
  for (const [choice, by] of RANK_BYS) {
    const line = firstLine(changeKind(oneLine(), 0, choice));
    expect(line).toMatchObject({ kind: "rank", by, within: "50" });
    expect(kindChoiceOf(line)).toBe(choice);
    expect(JSON.stringify(conditionOf(line))).toBe(`{"kind":"rank","by":"${by}","within":50}`);
  }
});

test("순위 종류를 바꿔도 입력한 순위 숫자는 남고, 다른 종류로 바꾸면 그 종류의 기본값이다", () => {
  const edited = editCondition(changeKind(oneLine(), 0, "volume_rank"), { ...asKind("rank"), by: "volume", within: "30" });
  const gain = changeKind(edited, 0, "gain_rank");
  expect(conditionOf(firstLine(gain))).toEqual({ kind: "rank", by: "gain", within: 30 });
  expect(changeKind(gain, 0, "gain_rank")).toEqual(gain);
  expect(conditionOf(firstLine(changeKind(gain, 0, "market_cap")))).toEqual({ kind: "market_cap", min: 300_000_000_000, max: null });
});

test("순위는 빈 값, 0, 음수, 소수를 막고 1 이상의 정수와 쉼표 숫자를 받는다", () => {
  for (const within of ["", "  ", "0", "-5", "1.5", "abc"]) {
    expect(errorsIn({ ...asKind("rank"), within }), within).toEqual({ within: "1 이상의 정수를 넣으세요" });
  }
  expect(conditionOf({ ...asKind("rank"), within: "1" })).toEqual({ kind: "rank", by: "traded_value", within: 1 });
  expect(conditionOf({ ...asKind("rank"), within: "1,200" })).toEqual({ kind: "rank", by: "traded_value", within: 1200 });
});

test("순위 줄은 봉 조건이 아니라 분봉 설정과 필요 봉 수에 끼지 않는다", () => {
  const draft = changeKind(oneLine(), 0, "loss_rank");
  const check = checkDraft(named(draft), "new", []);
  expect(check.ok && check.screen.minuteBars).toBeUndefined();
});

test("저장한 순위 조건식은 다른 조건과 섞여도 그대로 열리고 다시 저장하면 같은 JSON이다", () => {
  const saved: Screen = {
    id: "rank",
    name: "순위와 이평",
    markets: ["kospi"],
    exclude: ["etf"],
    conditions: [
      { kind: "rank", by: "gain", within: 20 },
      { kind: "ma_alignment", period: "D", recentBars: 1, method: "sma", lengths: [5, 20, 60], order: "bullish" },
      { kind: "rank", by: "loss", within: 200 },
    ],
  };
  const draft = draftOf(saved);
  expect(draft.conditions.map(kindChoiceOf)).toEqual(["gain_rank", "ma_alignment", "loss_rank"]);
  const check = checkDraft(draft, saved.id, [saved]);
  expect(check).toEqual({ ok: true, screen: saved });
  expect(check.ok && JSON.stringify(check.screen)).toBe(JSON.stringify(saved));
});

test("순위 조건이 없는 기존 조건식의 저장 형식은 그대로다", () => {
  for (const screen of [weekly, everyKind, everyIndicator]) {
    const check = checkDraft(draftOf(screen), screen.id, [screen]);
    expect(check.ok && JSON.stringify(check.screen)).toBe(JSON.stringify(screen));
    expect(JSON.stringify(screen)).not.toContain("rank");
  }
});

test("거래량 기준봉 고가 돌파의 3개 옵션을 켜고 끄고 검증·직렬화한다", () => {
  const withOptions: Screen = {
    id: "vpb",
    name: "기준봉 돌파",
    markets: [],
    exclude: [],
    conditions: [
      {
        kind: "volume_pivot_breakout",
        period: "D",
        recentBars: 3,
        n: 4,
        streak: 2,
        within: 5,
        closeVsPivotMinPct: 0,
        closeVsPivotMaxPct: 8,
      },
    ],
  };
  const draft = draftOf(withOptions);
  expect(draft.conditions[0]).toMatchObject({
    kind: "volume_pivot_breakout",
    n: "4",
    streak: "2",
    within: "5",
    closeMinPct: "0",
    closeMaxPct: "8",
  });
  const ok = checkDraft(draft, withOptions.id, [withOptions]);
  expect(ok).toEqual({ ok: true, screen: withOptions });

  const invalid = checkCondition({
    ...draft.conditions[0]!,
    kind: "volume_pivot_breakout",
    n: "4",
    streak: "0",
    within: "0",
    closeMinPct: "10",
    closeMaxPct: "5",
  });
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) {
    expect(invalid.errors.streak).toBeDefined();
    expect(invalid.errors.within).toBeDefined();
    expect(invalid.errors.closeMaxPct).toBeDefined();
  }

  const plain: Screen = {
    id: "vpb-plain",
    name: "기준봉 기본",
    markets: [],
    exclude: [],
    conditions: [{ kind: "volume_pivot_breakout", period: "D", recentBars: 1, n: 4 }],
  };
  const plainCheck = checkDraft(draftOf(plain), plain.id, [plain]);
  expect(plainCheck).toEqual({ ok: true, screen: plain });
  expect(plainCheck.ok && Object.keys(plainCheck.screen.conditions[0]!)).toEqual(["kind", "period", "recentBars", "n"]);
});

test("기간 내 거래량을 고르면 기존 봉 주기·최근 기간과 무관하게 일봉·최근 5봉·200,000으로 시작하고 다시 골라도 고친 값이 남는다", () => {
  for (const period of ["D", "W", "5m"] as const) {
    const start = editCondition(oneLine(), { ...firstLine(oneLine()), period, recentBars: "12" });
    const volume = changeKind(start, 0, "volume_range");
    const line = firstLine(volume);
    expect(kindChoiceOf(line)).toBe("volume_range");
    expect(conditionOf(line)).toEqual({ kind: "value_range", period: "D", recentBars: 5, field: "volume", min: 200_000, max: null });
    if (line.kind !== "value_range") throw new Error("값 범위 줄이어야 한다");
    const edited = editCondition(volume, { ...line, period: "W", recentBars: "10", min: "500000" });
    expect(changeKind(edited, 0, "volume_range")).toEqual(edited);
  }
});

test("기간 내 거래대금을 고르면 기존 봉 주기·최근 기간과 무관하게 일봉·최근 5봉·1,000억 원으로 시작한다", () => {
  for (const period of ["D", "5m"] as const) {
    const start = editCondition(oneLine(), { ...firstLine(oneLine()), period, recentBars: "3" });
    const traded = changeKind(start, 0, "traded_value_range");
    const line = firstLine(traded);
    expect(kindChoiceOf(line)).toBe("traded_value_range");
    expect(conditionOf(line)).toEqual({ kind: "value_range", period: "D", recentBars: 5, field: "traded_value", min: 100_000_000_000, max: null });
  }
});

test("쉼표가 있든 없든 같은 숫자를 입력하면 동일한 조건 JSON으로 저장된다", () => {
  const volume = firstLine(changeKind(oneLine(), 0, "volume_range"));
  const traded = firstLine(changeKind(oneLine(), 0, "traded_value_range"));
  if (volume.kind !== "value_range" || traded.kind !== "value_range") throw new Error("값 범위 줄이어야 한다");
  expect(JSON.stringify(conditionOf({ ...volume, min: "200,000", max: "5,000,000" }))).toBe(
    JSON.stringify(conditionOf({ ...volume, min: "200000", max: "5000000" })),
  );
  expect(JSON.stringify(conditionOf({ ...traded, min: "1,000", max: "" }))).toBe(
    JSON.stringify(conditionOf({ ...traded, min: "1000", max: "" })),
  );
});

test("저장된 거래량·거래대금 값 범위 조건은 기간 내 거래량·기간 내 거래대금으로 열리고 그대로 저장된다", () => {
  const saved: Screen = {
    id: "trade-ranges",
    name: "기간 내 거래",
    markets: [],
    exclude: [],
    conditions: [
      { kind: "value_range", period: "D", recentBars: 5, field: "volume", min: 200_000, max: null },
      { kind: "value_range", period: "W", recentBars: 4, field: "volume", min: null, max: 1_000_000 },
      { kind: "value_range", period: "5m", recentBars: 3, field: "volume", min: 100_000, max: 5_000_000 },
      { kind: "value_range", period: "D", recentBars: 5, field: "traded_value", min: 100_000_000_000, max: null },
      { kind: "value_range", period: "W", recentBars: 2, field: "traded_value", min: null, max: 50_000_000_000 },
      { kind: "value_range", period: "5m", recentBars: 6, field: "traded_value", min: 10_000_000_000, max: 300_000_000_000 },
    ],
  };
  const draft = draftOf(saved);
  expect(draft.conditions.map(kindChoiceOf)).toEqual([
    "volume_range",
    "volume_range",
    "volume_range",
    "traded_value_range",
    "traded_value_range",
    "traded_value_range",
  ]);
  expect(draft.conditions.map(conditionOf)).toEqual(saved.conditions);
  const check = checkDraft(draft, saved.id, [saved]);
  expect(check).toEqual({ ok: true, screen: saved });
  expect(check.ok && JSON.stringify(check.screen)).toBe(JSON.stringify(saved));
});
