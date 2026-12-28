import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { locate, periodIn } from "../codeText";
import { DEFAULT_SOURCE } from "../defaultSource";
import { TEMPLATES } from "../templates";
import { barUnitOf, ruleSentence, type Sentence } from "./ruleSentence";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const read = (source: string) => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics[0]?.message);
  const located = locate(source, analysis.source);
  const minute = analysis.strategy?.minute ?? false;
  return ruleSentence(source, analysis.summary, located, barUnitOf(periodIn(located) ?? "1D", minute), minute);
};

const textOf = (sentence: Sentence) => (sentence.head ? `${sentence.head}: ` : "") + sentence.parts.map((part) => (part.kind === "text" ? part.text : `[${part.text}]`)).join("");

const said = (source: string) => read(source).sentences.map(textOf).join(" ");

const EXPECTED: Record<string, string[]> = {
  "new-high": [
    "최근 [60일] 가운데 가장 높은 값을 넘고 거래대금이 20일 평균의 [2배]를 넘고 종가가 60일선보다 높고 14일 RSI가 80을 넘지 않으면 [다음날 시가]에 삽니다.",
    "종가가 5일선 아래로 내려가면 팝니다.",
    "산 날부터 [40일 뒤] [시가]에 팝니다.",
    "그 전에 [8%] 잃거나 [20%] 벌면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 60일 상승률이 높은 것부터 삽니다.",
  ],
  "atr-breakout": [
    "종가가 20일선에 14일 평균 진폭의 [2배]를 더한 값보다 높으면 [다음날 시가]에 삽니다.",
    "종가가 20일선보다 낮으면 팝니다.",
    "[8%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 20일 상승률이 높은 것부터 삽니다.",
  ],
  "bb-squeeze-breakout": [
    "종가가 [20일] 볼린저 위 선(표준편차 [2배])보다 높고 거래대금이 20일 평균의 1.5배를 넘으면 [다음날 시가]에 삽니다.",
    "종가가 [20일] 볼린저 가운데 선보다 낮으면 팝니다.",
    "[8%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 20일 상승률이 높은 것부터 삽니다.",
  ],
  "ma20-pullback": [
    "[20일선]이 [60일선]보다 높고 종가가 [20일선]을 뚫고 올라가고 거래대금이 10억원을 넘으면 [다음날 시가]에 삽니다.",
    "종가가 [20일선]의 0.97배보다 낮으면 팝니다.",
    "산 날부터 [20일 뒤] [시가]에 팝니다.",
    "그 전에 [7%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 60일 상승률이 높은 것부터 삽니다.",
  ],
  "high-pullback": [
    "최근 [60일] 가운데 가장 높은 값을 넘은 지 1일 이상이고 최근 [60일] 가운데 가장 높은 값을 넘은 지 [5일] 이하이고 종가가 5일선보다 높고 저가가 10일선 이하이면 [다음날 시가]에 삽니다.",
    "종가가 10일선보다 낮으면 팝니다.",
    "[7%] 잃으면 바로 팝니다.",
    "한 번에 [8종목]까지 담고, 자리가 모자라면 20일 상승률이 높은 것부터 삽니다.",
  ],
  "ema-pullback": [
    "[20일] 지수이동평균이 60일 지수이동평균보다 높고 14일 RSI가 [45]보다 낮고 종가가 시가보다 높으면 [다음날 시가]에 삽니다.",
    "종가가 60일 지수이동평균보다 낮으면 팝니다.",
    "[8%] 잃거나 가장 높았을 때보다 [10%] 내리면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 60일 상승률이 높은 것부터 삽니다.",
  ],
  "golden-cross": [
    "[5일선]이 [20일선]을 뚫고 올라가면 [다음날 시가]에 삽니다.",
    "[5일선]이 [20일선] 아래로 내려가면 팝니다.",
    "[7%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담습니다.",
  ],
  "aligned-trend": [
    "종가가 20일선보다 높고 20일선이 60일선보다 높고 60일선이 120일선보다 높으면 [다음날 시가]에 삽니다.",
    "종가가 20일선보다 낮으면 팝니다.",
    "가장 높았을 때보다 [12%] 내리면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 60일 상승률이 높은 것부터 삽니다.",
  ],
  "ichimoku-cloud": [
    "종가가 일목 구름 위쪽을 뚫고 올라가고 종가가 일목 기준선보다 높고 거래대금이 10억원을 넘으면 [다음날 시가]에 삽니다.",
    "종가가 일목 기준선보다 낮으면 팝니다.",
    "[8%] 잃거나 가장 높았을 때보다 [12%] 내리면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 60일 상승률이 높은 것부터 삽니다.",
  ],
  "rsi-oversold": [
    "14일 RSI가 [30]보다 낮고 종가가 120일선보다 높으면 [다음날 시가]에 삽니다.",
    "14일 RSI가 60보다 높으면 팝니다.",
    "산 날부터 [20일 뒤] [시가]에 팝니다.",
    "그 전에 [10%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담습니다.",
  ],
  "disparity": [
    "종가가 20일선의 [0.9배]보다 낮고 거래대금이 10억원을 넘으면 [다음날 시가]에 삽니다.",
    "종가가 20일선보다 높으면 팝니다.",
    "산 날부터 [15일 뒤] [시가]에 팝니다.",
    "그 전에 [12%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담습니다.",
  ],
  "bb-lower-rebound": [
    "종가가 [20일] 볼린저 아래 선(표준편차 [2배])보다 낮고 14일 RSI가 35보다 낮고 거래대금이 10억원을 넘으면 [다음날 시가]에 삽니다.",
    "종가가 [20일] 볼린저 가운데 선보다 높으면 팝니다.",
    "산 날부터 [15일 뒤] [시가]에 팝니다.",
    "그 전에 [10%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담습니다.",
  ],
  "momentum-top": [
    "120일 상승률 순위가 [10위] 안에 들면 [다음날 시가]에 삽니다.",
    "120일 상승률 순위가 30위 안에 들지 않으면 팝니다.",
    "한 번에 [10종목]까지 담습니다.",
  ],
  "weekly-momentum": [
    "매수: 종가가 (지난 주봉 기준 주봉 종가의 10봉 평균)보다 큼, 그리고 그날 종가의 60봉 변화율의 상위 20종목일 때 다음 봉 시가에 산다. 최대 10종목, 같은 비중. 후보가 많으면 종가의 60봉 변화율 큰 순.",
    "매도(주봉 추세 이탈): (종가가 (지난 주봉 기준 주봉 종가의 10봉 평균)보다 큼)이 아님이면 다음 봉 시가에 판다.",
    "[10%] 잃으면 바로 팝니다.",
  ],
  "vol-target-momentum": [
    "60일 상승률 순위가 [12위] 안에 들고 종가가 60일선보다 높으면 [다음날 시가]에 삽니다.",
    "종가가 60일선보다 낮으면 팝니다.",
    "[9%] 잃으면 바로 팝니다.",
    "한 번에 [12종목]까지 담고, 자리가 모자라면 60일 상승률이 높은 것부터 삽니다. 비중은 연 변동성 [15%]에 맞춥니다.",
  ],
  "monthly-rebalance": [
    "60일 상승률 순위가 10위 안에 들면 삽니다.",
    "한 번에 [10종목]까지 담습니다.",
  ],
  "quarterly-large": [
    "시가총액 순위가 20위 안에 들고 종가가 120일선보다 높으면 삽니다.",
    "한 번에 [20종목]까지 담습니다.",
  ],
  "weekly-lowvol": [
    "매수: 그날 -종가의 1봉 변화율의 20봉 표준편차의 상위 15종목, 그리고 종가가 종가의 60봉 평균보다 큼일 때 다음 봉 시가에 산다. 최대 15종목, 같은 비중.",
  ],
  "program-turn": [
    "[5일] 프로그램 순매수 합이 [5억원]을 넘고 프로그램 순매수가 플러스이고 종가가 20일선보다 높으면 [다음날 시가]에 삽니다.",
    "[5일] 프로그램 순매수 합이 마이너스이면 팝니다.",
    "[7%] 잃으면 바로 팝니다.",
    "한 번에 [10종목]까지 담고, 자리가 모자라면 [5일] 프로그램 순매수 합이 높은 것부터 삽니다.",
  ],
  "whale-breakout": [
    "최근 [20일] 가운데 가장 높은 값을 넘고 고래 순매수가 플러스이고 3일 고래 순매수 합이 플러스이면 [다음날 시가]에 삽니다.",
    "[7%] 잃거나 가장 높았을 때보다 [10%] 내리면 바로 팝니다.",
    "한 번에 [8종목]까지 담고, 자리가 모자라면 고래 순매수가 높은 것부터 삽니다.",
  ],
  "vi-rebreakout": [
    "최근 [5일] 안에 VI가 발동한 적이 있고 최근 10일 가운데 가장 높은 값을 넘고 종가가 시가보다 높으면 [다음날 시가]에 삽니다.",
    "산 날부터 [10일 뒤] [시가]에 팝니다.",
    "그 전에 [6%] 잃거나 [15%] 벌면 바로 팝니다.",
    "한 번에 [6종목]까지 담고, 자리가 모자라면 5일 상승률이 높은 것부터 삽니다.",
  ],
  "minute-range": [
    "최근 12봉 가운데 가장 높은 값을 넘고 거래량이 12봉 평균의 2배를 넘으면 삽니다.",
    "[2%] 잃거나 [3%] 벌거나 산 지 [12봉] 지나면 바로 팝니다.",
    "한 번에 [3종목]까지 담습니다.",
  ],
  "minute-volume": [
    "거래량이 20봉 평균의 [3배]를 넘고 종가가 시가보다 높으면 삽니다.",
    "[1.5%] 잃거나 [2%] 벌거나 산 지 [10봉] 지나면 바로 팝니다.",
    "한 번에 [3종목]까지 담습니다.",
  ],
  "minute-macd": [
    "[12]·[26] MACD가 [12]·[26]·9 MACD 신호선을 뚫고 올라가고 종가가 20봉선보다 높으면 삽니다.",
    "[12]·[26] MACD가 [12]·[26]·9 MACD 신호선 아래로 내려가면 팝니다.",
    "[2%] 잃거나 산 지 [16봉] 지나면 바로 팝니다.",
    "한 번에 [3종목]까지 담습니다.",
  ]
};

const UNPHRASED = ["weekly-momentum", "weekly-lowvol"];

test("기본 전략은 합니다체 문장이 되고 param과 손절·익절·보유·종목 수를 누를 수 있다", () => {
  expect(said(DEFAULT_SOURCE)).toBe(
    "최근 [60일] 가운데 가장 높은 값을 넘고 거래대금이 20일 평균의 [2배]를 넘고 종가가 60일선보다 높고 14일 RSI가 80을 넘지 않으면 [다음날 시가]에 삽니다. 종가가 5일선 아래로 내려가면 팝니다. 산 날부터 [40일 뒤] [시가]에 팝니다. 그 전에 [8%] 잃거나 [20%] 벌면 바로 팝니다. 한 번에 [10종목]까지 담고, 자리가 모자라면 60일 상승률이 높은 것부터 삽니다.",
  );
  expect(read(DEFAULT_SOURCE).absent).toEqual(["trailing_stop"]);
  expect(read(DEFAULT_SOURCE).unplaced).toEqual([]);
});

test.each(TEMPLATES.map((template) => [template.id, template] as const))("예시 %s의 문장", (id, template) => {
  const sentences = read(template.source).sentences.map(textOf);
  expect(sentences).toEqual(EXPECTED[id]);
  const fallbacks = sentences.filter((sentence) => /^(매수|매도)/.test(sentence));
  if (!UNPHRASED.includes(id)) expect(fallbacks).toEqual([]);
  for (const sentence of sentences.filter((item) => !/^(매수|매도)/.test(item))) {
    expect(sentence).toMatch(/(니다\.)$/);
    expect(sentence).not.toMatch(/undefined|NaN|\*|_|\(\)|[1-9]\d{4,}(?!,)/);
  }
});

test("주기에 따라 일·주·달·봉으로 센다", () => {
  const source = (period: string) => `strategy("x", period="${period}")\nbuy(when=close > sma(close, 20))\ntime_stop(4)\n`;
  expect(said(source("1W"))).toContain("종가가 20주선보다 높으면 [다음 주 시가]에 삽니다. 산 주부터 [4주 뒤] [시가]에 팝니다.");
  expect(said(source("1M"))).toContain("20달선");
  expect(said(source("5m"))).toContain("20봉선");
});

test("모르는 조건이 든 규칙은 그 규칙만 읽은 대로 요약을 그대로 쓴다", () => {
  const result = read('buy(when=close > open and tf("1W", close) > 0)\nsell(when=close < sma(close, 5))\nstop_loss(5)\n');
  const sentences = result.sentences.map(textOf);
  expect(sentences[0]).toMatch(/^매수: 종가가 시가보다 큼/);
  expect(sentences[1]).toBe("종가가 5일선보다 낮으면 팝니다.");
  expect(sentences[2]).toBe("[5%] 잃으면 바로 팝니다.");
  expect(sentences).toHaveLength(3);
});

test("for·if가 있으면 값을 짐작하지 않고 모두 요약으로 둔다", () => {
  const result = read("x = close\nfor i in range(3):\n    x = x + 1\nbuy(when=close > x)\n");
  expect(result.sentences.map(textOf)[0]).toMatch(/^매수: /);
  expect(result.absent).toEqual(["stop_loss", "take_profit", "trailing_stop", "time_stop"]);
});

test("not과 or는 뜻을 뒤집거나 잇고, and와 섞인 or는 요약으로 둔다", () => {
  expect(said("buy(when=not (rsi(close, 14) > 70 or close < open))\n")).toContain("14일 RSI가 70을 넘지 않고 종가가 시가보다 낮지 않으면 [다음날 시가]에 삽니다.");
  expect(said("buy(when=close > open or volume > 1000)\n")).toContain("종가가 시가보다 높거나 거래량이 1,000주를 넘으면 [다음날 시가]에 삽니다.");
  expect(said("buy(when=(close > open or close > high) and volume > 0)\n")).toMatch(/^매수: /);
});

test("문장에 나오지 않는 param은 따로 알려 준다", () => {
  expect(read('n = param(3, 1, 5, step=1, label="안 씀")\nbuy(when=close > open)\n').unplaced).toEqual([0]);
});

test("문장으로 못 읽은 청산 호출도 코드에 있으니 넣자고 하지 않는다", () => {
  const rule = read('strategy("a")\nbuy(when=close > sma(close, 20))\nstop_loss(+8)\n');
  expect(rule.absent).not.toContain("stop_loss");
  expect(rule.absent).toContain("take_profit");
});

test("주석과 따옴표 안의 청산 이름은 코드에 있는 것으로 치지 않는다", () => {
  expect(read('strategy("stop_loss(8)")\nbuy(when=close > sma(close, 20))\n# take_profit(20)\n').absent).toEqual(["stop_loss", "take_profit", "trailing_stop", "time_stop"]);
});

const PHRASES: ReadonlyArray<readonly [ending: string, holds: (x: number, a: number) => boolean]> = [
  ["80을 넘지 않으면", (x, a) => !(x > a)],
  ["80을 넘으면", (x, a) => x > a],
  ["80 이상이 아니면", (x, a) => !(x >= a)],
  ["80 이하가 아니면", (x, a) => !(x <= a)],
  ["80 이상이면", (x, a) => x >= a],
  ["80 이하이면", (x, a) => x <= a],
  ["80보다 높으면", (x, a) => x > a],
  ["80보다 낮지 않으면", (x, a) => !(x < a)],
  ["80보다 낮으면", (x, a) => x < a],
];

const COMPARE: Record<string, (x: number, a: number) => boolean> = { ">": (x, a) => x > a, "<": (x, a) => x < a, ">=": (x, a) => x >= a, "<=": (x, a) => x <= a };

test.each(Object.keys(COMPARE).flatMap((op) => [[op, false], [op, true]] as const))("RSI %s 80 (not: %s) 문장은 값이 없을 때도 코드와 같은 뜻이다", (op, negated) => {
  const inner = `rsi(close, 14) ${op} 80`;
  const sentence = said(`buy(when=${negated ? `not (${inner})` : inner})\n`);
  const phrase = PHRASES.find(([ending]) => sentence.includes(`14일 RSI가 ${ending} [다음날 시가]에 삽니다.`));
  expect(phrase, sentence).toBeDefined();
  for (const x of [79, 80, 81, Number.NaN]) expect(phrase![1](x, 80), `${sentence} x=${x}`).toBe(negated ? !COMPARE[op]!(x, 80) : COMPARE[op]!(x, 80));
});

test("종목끼리 견주는 >= 와 <= 도 값이 없으면 참이 되는 말을 쓰지 않는다", () => {
  expect(said("buy(when=close >= sma(close, 20))\n")).toContain("종가가 20일선 이상이면 [다음날 시가]에 삽니다.");
  expect(said("buy(when=not (close > sma(close, 20) and value > 100))\n")).toContain("종가가 20일선보다 높지 않거나 거래대금이 100원을 넘지 않으면 [다음날 시가]에 삽니다.");
});

test.each([
  "not (bars_since(cross_up(close, sma(close, 20))) > 5)",
  "not (count(vi_count > 0, 20) >= 1)",
  "not cross_up(close, sma(close, 20))",
])("일어난 적이 없는 경우가 있는 부정은 요약으로 둔다: %s", (condition) => {
  expect(said(`buy(when=${condition})\n`)).toMatch(/^매수: /);
});

test("같은 이름을 두 번 정의하면 뒤의 정의로 앞의 호출을 말하지 않는다", () => {
  expect(said("def n():\n    return 5\nbuy(when=close > sma(close, n()))\ndef n():\n    return 60\n")).toMatch(/^매수: /);
});

test("읽을 수 없는 손절이 있으면 손절을 넣자고 하지 않는다", () => {
  expect(read("buy(when=close > open)\nstop_loss(8 if True else 5)\n").absent).not.toContain("stop_loss");
});

test("문장의 숫자는 코드의 값을 반올림하지 않고 음수는 빼기 기호로 쓴다", () => {
  expect(said("buy(when=close > sma(close, 5) * 1.00000001)\nstop_loss(8.12345)\n")).toMatch(/1\.00000001배.*\[?8\.12345%/);
  expect(said("buy(when=roc(close, 5) > -3)\n")).toContain("−3%");
});

test("조사는 괄호로 덧붙인 폭과 봉 단위가 아니라 바로 앞말에 맞춘다", () => {
  expect(said("buy(when=bb_lower(close, 20, 2) > close)\n")).toContain("볼린저 아래 선(표준편차 2배)이 종가보다 높으면");
  const waited = (period: string) => said(`strategy("전략", period="${period}")\nbuy(when=bars_since(cross_up(close, sma(close, 20))) < 3)\n`);
  expect(waited("1W")).toContain("3주가 안 됐으면");
  expect(waited("1D")).toContain("3일이 안 됐으면");
});

test("첨자는 지난 봉의 값으로, 대입 연산과 여러 이름 담기는 담긴 값으로 말한다", () => {
  expect(said("buy(when=close > close[1])\n")).toBe("종가가 전날 종가보다 높으면 [다음날 시가]에 삽니다. 한 번에 10종목까지 담습니다.");
  expect(said("fast, slow = sma(close, 5), sma(close, 20)\nbuy(when=fast > slow)\n")).toContain("5일선이 20일선보다 높으면 [다음날 시가]에 삽니다.");
  expect(said("level = sma(close, 20)\nlevel *= 1.1\nbuy(when=close > level)\n")).toContain("종가가 20일선의 1.1배보다 높으면 [다음날 시가]에 삽니다.");
});

test.each([
  "fast, slow = ema(close, 5), ema(close, 20)",
  "fast = fast[1]",
  "fast, mid, slow = bb(close, 20, 2)",
  "fast += sma(close, 20)[1] / 2",
])("다시 담은 뒤에는 앞의 값으로 말하지 않는다: %s", (again) => {
  expect(said(`fast = sma(close, 5)\n${again}\nbuy(when=close > fast)\n`)).not.toContain("종가가 5일선보다 높으면");
});

test("인수가 셋인 max는 일목 구름으로 말하지 않는다", () => {
  expect(said("buy(when=close > max(ichimoku_span_a(), ichimoku_span_b(), high))\n")).toMatch(/^매수: /);
});

const timed = (buy: string, stop: string, period = "1D") => `strategy("x", period="${period}")\nbuy(when=close > sma(close, 20)${buy})\ntime_stop(${stop})\nstop_loss(8)\n`;
const AT = ', at="close"';

test.each([
  ["", "4", "[다음날 시가]에 삽니다.", "산 날부터 [4일 뒤] [시가]에 팝니다."],
  ["", '4, at="close"', "[다음날 시가]에 삽니다.", "산 날부터 [4일 뒤] [종가]에 팝니다."],
  [AT, "1", "[신호일 종가]에 삽니다.", "산 날부터 [1일 뒤] [시가]에 팝니다."],
  [AT, '1, at="close"', "[신호일 종가]에 삽니다.", "산 날부터 [1일 뒤] [종가]에 팝니다."],
  ["", '0, at="close"', "[다음날 시가]에 삽니다.", "산 [그날] [종가]에 팝니다."],
])("사는 때%s와 파는 때 %s를 칸으로 읽는다", (buy, stop, bought, sold) => {
  expect(said(timed(buy, stop))).toBe(`종가가 20일선보다 높으면 ${bought} ${sold} 그 전에 [8%] 잃으면 바로 팝니다. 한 번에 10종목까지 담습니다.`);
});

test.each([
  ["1W", "[신호 난 주 종가]에 삽니다.", "산 [그 주] [종가]에 팝니다."],
  ["1M", "[신호 난 달 종가]에 삽니다.", "산 [그 달] [종가]에 팝니다."],
])("주봉·월봉(%s)은 그 단위로 말한다", (period, bought, sold) => {
  expect(said(timed(AT, "1", period))).toContain(bought);
  expect(said(timed("", '0, at="close"', period))).toContain(sold);
});

test("신호일 종가에 사면 어림값이라 하고 다음날 시가에 산다는 곁글은 뺀다", () => {
  const closed = read(timed(AT, '1, at="close"'));
  expect(closed.approximate).toBe(true);
  expect(closed.asides.map(textOf)).toContain("같은 종가에 판 돈으로는 그 종가에 새로 사지 않습니다.");
  const opened = read(timed("", "1"));
  expect(opened.approximate).toBe(false);
  expect(opened.asides.map(textOf).join()).not.toContain("시가에 합니다");
  expect(read('buy(when=close > open and tf("1W", close) > 0, at="close")\n').approximate).toBe(true);
  expect(read('buy(when=close > open and tf("1W", close) > 0)\n').asides.map(textOf)).toContain("매수는 신호가 나온 다음 날 시가에 합니다.");
});

test.each([
  ['buy(when=close > sma(close, 20))\ntime_stop(5)\nrebalance(every="weekly", hold=close > open)\n'],
  ['strategy("x", period="5m")\nbuy(when=close > sma(close, 20))\ntime_stop(5)\n'],
])("분봉과 rebalance 전략은 칸 없이 지금 문장 그대로다", (source) => {
  expect(said(source)).toMatch(/^종가가 20[일봉]선보다 높으면 삽니다\. 산 지 \[5[일봉]\] 지나면 바로 팝니다\./);
});
