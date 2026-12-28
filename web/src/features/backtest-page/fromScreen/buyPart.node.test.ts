import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { sameBuyPart, sellsOnlyAfter, withBuyPart } from "./buyPart";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const compiles = (source: string) => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(`${analysis.diagnostics.map((item) => item.message).join("\n")}\n${source}`);
};

function swapped(target: string, donor: string): string {
  const result = withBuyPart(target, donor);
  if (!result.ok) throw new Error(result.reason);
  compiles(result.source);
  return result.source;
}

const IMPORTED = `strategy("신고가 조건식", period="1D")

universe(markets="kospi", exclude="etf")

c1 = high == highest(high, 60)
c2 = bars_since(value >= 1000000000) < 3
c3 = close > open

buy(when=c1 and (c2 or c3))
time_stop(20)
`;

const INDICATOR = `strategy("지표 조건식", period="1D")

c1_length = param(20, 5, 60, label="기간")
def c1_mid(n):
    return sma(close, n)

c1_line = c1_mid(c1_length)
c1_total = 0.0
for bar in bars:
    if close > open:
        c1_total += 1
    else:
        c1_total += 0
c1 = close > c1_line and c1_total > 3

c2 = market_cap >= 100000000000

buy(when=c1 and c2)
time_stop(20)
`;

test("원래 코드의 살 때는 자기 자신과 같다", () => {
  for (const source of [IMPORTED, INDICATOR]) {
    compiles(source);
    expect(sameBuyPart(source, source)).toBe(true);
  }
});

test.each([
  ["공백과 줄바꿈", IMPORTED.replace("buy(when=c1 and (c2 or c3))", "buy(\n    when=c1   and (c2 or c3),\n)")],
  ["주석", IMPORTED.replace("c3 = close > open", "# 양봉\nc3 = close > open  # 메모")],
  ["변수 이름", IMPORTED.replaceAll("c1", "new_high").replaceAll("c3", "up")],
  ["같은 값을 다르게 쓴 숫자", IMPORTED.replace("1000000000", "1_000_000_000")],
  ["파는 설정", IMPORTED.replace("time_stop(20)", "stop_loss(8)\ntime_stop(40)")],
  ["사는 때와 담는 종목 수", IMPORTED.replace("buy(when=c1 and (c2 or c3))", 'buy(when=c1 and (c2 or c3), max_positions=5, at="close")')],
  ["전략 이름", IMPORTED.replace("신고가 조건식", "내 전략")],
  ["적지 않아도 일봉인 봉 주기", IMPORTED.replace(', period="1D"', "")],
])("%s만 다르면 바꿈이 아니다", (_, edited) => {
  compiles(edited);
  expect(sameBuyPart(edited, IMPORTED)).toBe(true);
});

test.each([
  ["신고가 기간", IMPORTED.replace("highest(high, 60)", "highest(high, 120)")],
  ["조건을 뺌", IMPORTED.replace("c1 and (c2 or c3)", "c1")],
  ["또는을 모두로", IMPORTED.replace("c2 or c3", "c2 and c3")],
  ["대상 종목", IMPORTED.replace('markets="kospi"', 'markets="kosdaq"')],
  ["대상 종목을 뺌", IMPORTED.replace('universe(markets="kospi", exclude="etf")\n', "")],
  ["봉 주기", IMPORTED.replace('period="1D"', 'period="1W"')],
])("%s이 다르면 바꿈이다", (_, edited) => {
  compiles(edited);
  expect(sameBuyPart(edited, IMPORTED)).toBe(false);
});

test("지표 블록 안의 숫자나 들여쓰기 구조가 바뀌면 바꿈이다", () => {
  expect(sameBuyPart(INDICATOR.replace("c1_total += 1", "c1_total += 2"), INDICATOR)).toBe(false);
  expect(sameBuyPart(INDICATOR.replace("param(20,", "param(21,"), INDICATOR)).toBe(false);
  expect(sameBuyPart(INDICATOR.replace("    else:\n        c1_total += 0\n", ""), INDICATOR)).toBe(false);
});

describe("살 때만 바꾼다", () => {
  const EDITED = `strategy("내가 고친 전략", period="1D", capital=50_000_000)

universe(markets="kosdaq")

c1 = high == highest(high, 120)
c3 = close > open
exit_length = param(5, 3, 20, label="청산 이평")
exit_line = sma(close, exit_length)

buy(when=c1 and c3, rank=value, max_positions=4, at="close")
sell(when=cross_down(close, exit_line), label="이평 이탈")
stop_loss(7)
take_profit(30)
time_stop(10)
costs(commission=0.02)
`;

  test("조건식대로 되돌리면 살 때만 돌아오고 파는 설정·비용·이름·사는 때는 남는다", () => {
    const restored = swapped(EDITED, IMPORTED);
    expect(sameBuyPart(restored, IMPORTED)).toBe(true);
    expect(restored).toContain('strategy("내가 고친 전략", period="1D", capital=50_000_000)');
    expect(restored).toContain('exit_length = param(5, 3, 20, label="청산 이평")\nexit_line = sma(close, exit_length)');
    expect(restored).toContain('buy(when=c1 and (c2 or c3), rank=value, max_positions=4, at="close")');
    expect(restored).toContain('sell(when=cross_down(close, exit_line), label="이평 이탈")\nstop_loss(7)\ntake_profit(30)\ntime_stop(10)\ncosts(commission=0.02)');
    expect(restored).not.toContain("highest(high, 120)");
  });

  test("조건식대로는 봉 주기도 가져온 것으로 되돌리고 파는 설정의 글자는 둔다", () => {
    const weekly = EDITED.replace('period="1D"', 'period="1W"');
    compiles(weekly);
    const restored = swapped(weekly, IMPORTED);
    expect(sameBuyPart(restored, IMPORTED)).toBe(true);
    expect(restored).toContain('strategy("내가 고친 전략", period="1D", capital=50_000_000)');
    expect(restored).toContain('sell(when=cross_down(close, exit_line), label="이평 이탈")\nstop_loss(7)\ntake_profit(30)\ntime_stop(10)\ncosts(commission=0.02)');
  });

  test("가져온 쪽의 봉 주기를 적지 않은 전략에도 넣는다", () => {
    const weekly = IMPORTED.replace('period="1D"', 'period="1W"');
    const restored = swapped(EDITED.replace(', period="1D"', ""), weekly);
    expect(restored).toContain('strategy("내가 고친 전략", period="1W", capital=50_000_000)');
  });

  test("파는 때와 함께 쓰는 문장은 남기고 넣는 쪽 이름을 바꾼다", () => {
    const shared = EDITED.replace("sell(when=cross_down(close, exit_line)", "sell(when=cross_down(close, exit_line) and not c1");
    const restored = swapped(shared, IMPORTED);
    expect(restored).toContain("c1 = high == highest(high, 120)");
    expect(restored).toContain("c1_2 = high == highest(high, 60)");
    expect(restored).toContain("buy(when=c1_2 and (c2 or c3)");
    expect(restored).toContain("and not c1,");
    expect(sameBuyPart(restored, IMPORTED)).toBe(true);
  });

  test("def와 for, param이 든 살 때도 옮기고, 다시 바꾸면 흔적이 남지 않는다", () => {
    const moved = swapped(EDITED, INDICATOR);
    expect(sameBuyPart(moved, INDICATOR)).toBe(true);
    expect(moved).not.toContain("universe");
    expect(moved).toContain("c1_length = param(20, 5, 60, label=\"기간\")");
    const back = swapped(moved, IMPORTED);
    expect(sameBuyPart(back, IMPORTED)).toBe(true);
    expect(back).not.toContain("c1_");
    expect(back).not.toContain("for bar in bars");
    expect(back).toContain("stop_loss(7)");
  });
});

test.each([
  ["buy가 둘", IMPORTED.replace("time_stop(20)", "buy(when=c3)\ntime_stop(20)")],
  ["buy가 블록 안", IMPORTED.replace("buy(when=c1 and (c2 or c3))", "if True:\n    buy(when=c1)")],
  ["buy가 없음", IMPORTED.replace("buy(when=c1 and (c2 or c3))\n", "")],
])("살 때를 읽지 못하는 코드(%s)는 바꾸지 않고 이유를 준다", (_, unreadable) => {
  const result = withBuyPart(unreadable, IMPORTED);
  expect(result.ok).toBe(false);
  expect(!result.ok && result.reason).toMatch(/살 때만 바꿀 수 없습니다/);
});

test.each([
  ["time_stop(20)", true],
  ["time_stop(21)", false],
  ["time_stop(20, at=\"close\")", false],
  ["stop_loss(8)\ntime_stop(20)", false],
  ["sell(when=close < open)", false],
])("파는 때가 %s이면 가져올 때 넣은 그대로인지 %s", (exits, expected) => {
  expect(sellsOnlyAfter(IMPORTED.replace("time_stop(20)", exits), 20)).toBe(expected);
});

const CONVERTED = `strategy("대조", period="1D")

universe(markets="kosdaq", exclude="etf")

c1 = bars_since(high == highest(high, 20)) < 3
c2 = defined(rsi(close, 14)) and rsi(close, 14) <= 45
c3 = bars_since(cross_up(sma(close, 5), sma(close, 20))) < 5
c4 = defined(market_cap) and market_cap >= 100000000000
c5_day = program_net if defined(program_net) else 0
c5_sum = sum(c5_day, 5) if defined(sum(c5_day, 5)) else cum(c5_day)
c5 = bars_since(defined(program_net) or defined(whale_net) or defined(vi_count)) < 5 and c5_sum >= 100000000
c6_day = whale_net if defined(whale_net) else 0
c6_sum = sum(c6_day, 3) if defined(sum(c6_day, 3)) else cum(c6_day)
c6 = bars_since(defined(program_net) or defined(whale_net) or defined(vi_count)) < 3 and c6_sum >= -50000000 and c6_sum <= 500000000
c7_day = vi_count if defined(vi_count) else 0
c7_sum = sum(c7_day, 5) if defined(sum(c7_day, 5)) else cum(c7_day)
c7 = bars_since(defined(program_net) or defined(whale_net) or defined(vi_count)) < 5 and c7_sum >= 1
c8_n = param(20, 5, 60, label="n")
def c8_폭(k):
    return highest(high, k) - lowest(low, k)
if close > open:
    c8_점수 = 1
else:
    c8_점수 = 0
for c8_i in range(2):
    c8_점수 += 1 if close > sma(close, c8_n + c8_i) else 0
c8_넓음 = c8_폭(5) * 3 > c8_폭(c8_n)
c8_강함 = c8_점수 > 1 and c8_넓음
c8 = c8_강함
c9_run = 0
for c9_bar in bars:
    if close > open:
        c9_run += 1
    else:
        c9_run = 0
c9_0pick = c9_run >= 2
c9 = bars_since(c9_0pick) < 3

buy(when=c1 and (c2 or c3) and c4 and (c5 or c6 or c7) and c8 and c9)
time_stop(20)
`;

test("변환기가 만든 코드의 도움 줄과 묶음까지 살 때로 옮기고 되돌린다", () => {
  const mine = `strategy("내 전략", period="1D")

c1 = close > sma(close, 20)
c8_점수 = close - open

buy(when=c1, max_positions=3)
sell(when=c8_점수 < 0)
stop_loss(5)
`;
  compiles(CONVERTED);
  compiles(mine);
  const moved = swapped(mine, CONVERTED);
  expect(sameBuyPart(moved, CONVERTED)).toBe(true);
  expect(moved).toContain("c8_점수 = close - open");
  expect(moved).toContain("sell(when=c8_점수 < 0)\nstop_loss(5)");
  expect(moved).toContain("max_positions=3)");
  expect(sameBuyPart(moved.replace("c9_run += 1", "c9_run += 2"), CONVERTED)).toBe(false);
  const back = swapped(moved, mine);
  expect(sameBuyPart(back, mine)).toBe(true);
  expect(back).not.toMatch(/c5_|c6_|c7_|c8_폭|c8_n|c9_|for |def |universe/);
});
