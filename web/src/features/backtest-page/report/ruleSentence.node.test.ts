import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { locate, periodIn, setLiteral } from "../codeText";
import { DEFAULT_SOURCE } from "../defaultSource";
import { TEMPLATES } from "../templates";
import { EIGHT_WITH_OR, FOUR_CONDITIONS, ONE_CONDITION, WITH_LOOP } from "./fixtures/complexStrategies";
import { nominal } from "./phrase";
import { barUnitOf, partsOf, plainText, rowsOf, ruleBoard, type ConditionRow, type Part, type RuleBoard } from "./ruleSentence";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const analyzed = (source: string) => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(`${analysis.diagnostics[0]?.message}\n${source}`);
  return { analysis, located: locate(source, analysis.source) };
};

const read = (source: string): RuleBoard => {
  const { analysis, located } = analyzed(source);
  const minute = analysis.strategy?.minute ?? false;
  return ruleBoard(source, analysis.summary, located, barUnitOf(periodIn(located) ?? "1D", minute), minute);
};

const marked = (parts: Part[]) => parts.map((part) => (part.kind === "text" ? part.text : part.kind === "choice" ? `{${part.text}}` : part.slot.kind === "param" ? `[${part.text}]` : `<${part.text}>`)).join("");

const rowText = (row: ConditionRow) => `${row.parts ? marked(row.parts) : `{ } ${row.code}`}${row.without === null ? "" : " ×"}`;

const buyRows = (board: RuleBoard) => board.buy.items.map((item) => (item.kind === "one" ? rowText(item.row) : item.rows.map(rowText)));

const said = (source: string) => buyRows(read(source));

const EXPECTED: Record<string, { buy: (string | string[])[]; sells: string[] }> = {
  "new-high": { buy: ["[60일] 신고가 ×", "거래대금 <20일> 평균의 [2배] 넘음 ×", "<60일선> 위 ×", "<14일> RSI가 <80>을 넘지 않음 ×"], sells: ["종가가 <5일선> 아래로 내려감"] },
  "atr-breakout": { buy: ["종가가 20일선에 <14일> 평균 진폭의 [2배]를 더한 값보다 높음"], sells: ["20일선 아래"] },
  "bb-squeeze-breakout": { buy: ["종가가 [20일] 볼린저 위 선(표준편차 [2배])보다 높음 ×", "거래대금 <20일> 평균의 <1.5배> 넘음 ×"], sells: ["종가가 [20일] 볼린저 가운데 선보다 낮음"] },
  "ma20-pullback": { buy: ["[20일선]이 [60일선]보다 높음 ×", "종가가 [20일선]을 뚫고 올라감 ×", "거래대금 <10억원> 넘음 ×"], sells: ["종가가 [20일선]의 <0.97배>보다 낮음"] },
  "high-pullback": { buy: ["최근 [60일] 가운데 가장 높은 값을 넘은 지 <1일> 이상임 ×", "최근 [60일] 가운데 가장 높은 값을 넘은 지 [5일] 이하임 ×", "<5일선> 위 ×", "저가가 <10일선> 이하임 ×"], sells: ["<10일선> 아래"] },
  "ema-pullback": { buy: ["[20일] 지수이동평균이 <60일> 지수이동평균보다 높음 ×", "<14일> RSI [45]보다 낮음 ×", "종가가 시가보다 높음 ×"], sells: ["종가가 <60일> 지수이동평균보다 낮음"] },
  "golden-cross": { buy: ["[5일선]이 [20일선]을 뚫고 올라감"], sells: ["[5일선]이 [20일선] 아래로 내려감"] },
  "aligned-trend": { buy: ["20일선 위 ×", "20일선이 60일선보다 높음 ×", "60일선이 <120일선>보다 높음 ×"], sells: ["20일선 아래"] },
  "ichimoku-cloud": { buy: ["종가가 일목 구름 위쪽을 뚫고 올라감 ×", "종가가 일목 기준선보다 높음 ×", "거래대금 <10억원> 넘음 ×"], sells: ["종가가 일목 기준선보다 낮음"] },
  "rsi-oversold": { buy: ["<14일> RSI [30]보다 낮음 ×", "<120일선> 위 ×"], sells: ["<14일> RSI <60>보다 높음"] },
  disparity: { buy: ["종가가 20일선의 [0.9배]보다 낮음 ×", "거래대금 <10억원> 넘음 ×"], sells: ["20일선 위"] },
  "bb-lower-rebound": { buy: ["종가가 [20일] 볼린저 아래 선(표준편차 [2배])보다 낮음 ×", "<14일> RSI <35>보다 낮음 ×", "거래대금 <10억원> 넘음 ×"], sells: ["종가가 [20일] 볼린저 가운데 선보다 높음"] },
  "momentum-top": { buy: ["120일 상승률 순위가 [10위] 안에 듦"], sells: ["120일 상승률 순위가 30위 안에 들지 않음"] },
  "weekly-momentum": { buy: ['{ } close > tf("1W", sma(close, 10)) ×', "<60일> 상승률 순위가 <20위> 안에 듦 ×"], sells: ['{ } not close > tf("1W", sma(close, 10))'] },
  "vol-target-momentum": { buy: ["60일 상승률 순위가 [12위] 안에 듦 ×", "<60일선> 위 ×"], sells: ["<60일선> 아래"] },
  "monthly-rebalance": { buy: ["60일 상승률 순위가 10위 안에 듦"], sells: [] },
  "quarterly-large": { buy: ["시가총액 순위가 20위 안에 듦", "120일선 위"], sells: [] },
  "weekly-lowvol": { buy: ["{ } rank_top(calm, top)", "60일선 위"], sells: [] },
  "program-turn": { buy: ["[5일] 프로그램 순매수 합 [5억원] 넘음 ×", "프로그램 순매수 플러스 ×", "<20일선> 위 ×"], sells: ["[5일] 프로그램 순매수 합 마이너스"] },
  "whale-breakout": { buy: ["[20일] 신고가 ×", "고래 순매수 플러스 ×", "<3일> 고래 순매수 합 플러스 ×"], sells: [] },
  "vi-rebreakout": { buy: ["최근 [5일] 안에 VI가 발동한 적이 있음 ×", "<10일> 신고가 ×", "종가가 시가보다 높음 ×"], sells: [] },
  "minute-range": { buy: ["<12봉> 신고가 ×", "거래량 <12봉> 평균의 <2배> 넘음 ×"], sells: [] },
  "minute-volume": { buy: ["거래량 <20봉> 평균의 [3배] 넘음 ×", "종가가 시가보다 높음 ×"], sells: [] },
  "minute-macd": { buy: ["[12]·[26] MACD가 [12]·[26]·9 MACD 신호선을 뚫고 올라감 ×", "<20봉선> 위 ×"], sells: ["[12]·[26] MACD가 [12]·[26]·9 MACD 신호선 아래로 내려감"] },
};

const COMPLEX: [string, string, (string | string[])[], string[]][] = [
  ["조건 1개", ONE_CONDITION, ["<5일선>이 <20일선>을 뚫고 올라감"], []],
  ["조건 4개", FOUR_CONDITIONS, ["[60일] 신고가 ×", "거래대금 <20일> 평균의 [2배] 넘음 ×", "<60일선> 위 ×", "<14일> RSI <80>보다 낮음 ×"], ["<20일선> 아래"]],
  [
    "또는이 섞인 8개",
    EIGHT_WITH_OR,
    ["[60일] 신고가 ×", "거래대금 <20일> 평균의 [2배] 넘음 ×", ["<5일> 프로그램 순매수 합 플러스 ×", "<5일> 고래 순매수 합 플러스 ×"], "<60일선> 위 ×", "<14일> RSI <80>보다 낮음 ×", "시가총액 <3,000억원> 넘음 ×", "종가가 시가보다 높음 ×", "{ } open / close[1] < 1.05 ×"],
    ["<5일선> 아래", "<5일> 프로그램 순매수 합 마이너스"],
  ],
  ["반복문", WITH_LOOP, ["{ } score >= need ×", "{ } heat > 0.15 ×"], ["{ } score < 2"]],
];

const EVERY_SOURCE: [string, string][] = [...TEMPLATES.map((template): [string, string] => [template.id, template.source]), ...COMPLEX.map(([name, source]): [string, string] => [name, source])];

test.each(TEMPLATES.map((template) => [template.id, template] as const))("예시 %s의 조건 줄", (id, template) => {
  const board = read(template.source);
  expect({ buy: buyRows(board), sells: board.sells.map(rowText) }).toEqual(EXPECTED[id]);
  expect(board.buy.kept).toEqual([]);
  expect(board.kept).toEqual([]);
  for (const row of [...rowsOf(board.buy.items), ...board.sells]) if (row.parts) expect(plainText(row.parts)).not.toMatch(/undefined|NaN|\*|_|\(\)|니다/);
});

test.each(COMPLEX)("%s", (_, source, buy, sells) => {
  const board = read(source);
  expect(buyRows(board)).toEqual(buy);
  expect(board.sells.map(rowText)).toEqual(sells);
});

test("기본 전략은 조건 네 줄과 한 번에 담는 종목, 손절·익절·보유가 된다", () => {
  const board = read(DEFAULT_SOURCE);
  expect(buyRows(board)).toEqual(EXPECTED["new-high"]!.buy);
  expect(marked(board.buy.holding)).toBe("한 번에 <10종목>, 자리가 모자라면 60일 상승률 높은 것부터");
  expect(board.buy.fill?.text).toBe("다음날 시가");
  expect(Object.fromEntries(Object.entries(board.exits).map(([call, setting]) => [call, marked([setting.part])]))).toEqual({ stop_loss: "<8%>", take_profit: "<20%>", time_stop: "<40일>" });
  expect(board.holdAt).toBe("open");
  expect(board.absent).toEqual(["trailing_stop"]);
  expect(board.unplaced).toEqual([]);
});

test("못 옮긴 조건의 줄 번호는 쓴 줄과 그 이름을 정하는 줄과 반복문 블록을 모두 담는다", () => {
  expect(rowsOf(read(WITH_LOOP).buy.items).map((row) => [row.code, row.lines])).toEqual([
    ["score >= need", [2, 3, 4, 5, 7]],
    ["heat > 0.15", [1, 6, 7]],
  ]);
  expect(read(WITH_LOOP).unplaced).toEqual([0, 1]);
});

const codes = (board: RuleBoard) => rowsOf(board.buy.items).map((row) => row.code);

describe("빼기", () => {
  test.each(EVERY_SOURCE)("%s의 빼기는 그 조건만 코드에서 뺀다", (_, source) => {
    const before = codes(read(source));
    rowsOf(read(source).buy.items).forEach((row, at) => {
      if (row.without === null) return;
      expect(codes(read(row.without)), row.code).toEqual(before.filter((__, index) => index !== at));
    });
  });

  test("마지막 하나는 뺄 수 없다", () => {
    expect(rowsOf(read("buy(when=close > open)\n").buy.items)[0]!.without).toBeNull();
    const two = rowsOf(read("buy(when=close > open and volume > 0)\n").buy.items);
    expect(two.map((row) => row.without)).toEqual(["buy(when=volume > 0)\n", "buy(when=close > open)\n"]);
    expect(rowsOf(read(two[0]!.without!).buy.items)[0]!.without).toBeNull();
  });

  test("괄호와 부정이 섞여도 괄호 짝을 지키며 그 조건만 뺀다", () => {
    const rows = rowsOf(read("buy(when=((close > open) and (volume > 0 or value > 0)) and not (rsi(close, 14) > 70 or close < low))\n").buy.items);
    expect(rows.map((row) => row.code)).toEqual(["close > open", "volume > 0", "value > 0", "not rsi(close, 14) > 70", "not close < low"]);
    for (const [at, row] of rows.entries()) expect(codes(read(row.without!))).toEqual(rows.map((item) => item.code).filter((_, index) => index !== at));
  });

  test("이름으로 쓴 조건은 이름만 빠지고 정의 줄은 남는다", () => {
    const rows = rowsOf(read("up = close > open\nbuy(when=up and volume > 0)\n").buy.items);
    expect(rows[0]!.without).toBe("up = close > open\nbuy(when=volume > 0)\n");
  });
});

describe("코드에서 안전하게 바꿀 수 없는 것", () => {
  test("여러 곳에서 쓰는 이름 속의 조건과 숫자에는 빼기와 칩이 없다", () => {
    const board = read("shared = close > 100 and close > sma(close, 5)\nbuy(when=shared and volume > 0)\nsell(when=not shared)\n");
    expect(buyRows(board)).toEqual(["종가 100원보다 높음", "5일선 위", "거래량 0주 넘음 ×"]);
  });

  test("함수 속의 숫자는 글자다", () => {
    expect(said("def hot():\n    return volume > 1000\nbuy(when=hot() and close > 100)\n")).toEqual(["거래량 1,000주 넘음 ×", "종가 <100원>보다 높음 ×"]);
  });

  test("다시 담은 이름은 앞의 값으로 말하지 않고 그 숫자를 칩으로 두지 않는다", () => {
    expect(said("level = sma(close, 5)\nlevel = sma(close, 20)\nbuy(when=close > level)\n")).toEqual(["20일선 위"]);
  });

  test("청산의 숫자가 다른 곳에서도 쓰이면 글자다", () => {
    const board = read("stop = 8\nbuy(when=close > stop)\nstop_loss(stop)\n");
    expect(marked([board.exits.stop_loss!.part])).toBe("8%");
    expect(board.exits.stop_loss!.value).toBe(8);
  });

  test("반복문 안에서 다시 정한 이름은 앞의 값으로 말하지 않는다", () => {
    expect(said("x = close\nfor i in range(3):\n    x = x + 1\nbuy(when=close > x)\n")).toEqual(["{ } close > x"]);
  });
});

const boardTexts = (board: RuleBoard) => ({
  rows: [...rowsOf(board.buy.items), ...board.sells].map((row) => (row.parts ? marked(row.parts) : row.code)),
  holding: marked(board.buy.holding),
  exits: Object.values(board.exits).map((setting) => marked([setting.part])),
});

const literalsOf = (board: RuleBoard) =>
  [...[...rowsOf(board.buy.items), ...board.sells].flatMap((row) => row.parts ?? []), ...board.buy.holding, ...Object.values(board.exits).map((setting) => setting.part)].flatMap((part) => (part.kind === "number" && part.slot.kind === "literal" ? [{ value: part.value, slot: part.slot }] : []));

const changedCount = (before: ReturnType<typeof boardTexts>, after: ReturnType<typeof boardTexts>) =>
  [...before.rows, before.holding, ...before.exits].filter((text, at) => text !== [...after.rows, after.holding, ...after.exits][at]).length;

test.each(EVERY_SOURCE)("%s의 숫자 칩은 바꾸면 코드가 읽히고 그 줄만 바뀐다", (_, source) => {
  const { located } = analyzed(source);
  const board = read(source);
  const keys = literalsOf(board).map((literal) => literal.slot.key);
  expect(new Set(keys).size).toBe(keys.length);
  for (const { value, slot } of literalsOf(board)) {
    const next = Number((value + slot.step <= slot.high ? value + slot.step : value - slot.step).toPrecision(12));
    const edited = setLiteral(located, slot.range, next * slot.scale).source;
    expect(changedCount(boardTexts(board), boardTexts(read(edited))), `${slot.key} ${edited}`).toBe(1);
  }
});

test("억원 단위 숫자 칩은 화면 값에 1억을 곱해 코드에 쓴다", () => {
  const source = "buy(when=market_cap > 300000000000 and value > 5e8)\n";
  const [cap, value] = rowsOf(read(source).buy.items);
  const slot = (row: ConditionRow) => row.parts!.flatMap((part) => (part.kind === "number" && part.slot.kind === "literal" ? [part.slot] : []))[0]!;
  expect(slot(cap!)).toMatchObject({ label: "금액", scale: 1e8, low: 300, high: 30000, step: 100 });
  expect(setLiteral(analyzed(source).located, slot(cap!).range, 3100 * slot(cap!).scale).source).toContain("market_cap > 310000000000");
  expect(slot(value!)).toMatchObject({ scale: 1e8, low: 0.5, high: 50 });
});

test("주기에 따라 일·주·달·봉으로 센다", () => {
  const source = (period: string) => `strategy("x", period="${period}")\nbuy(when=close > sma(close, 20))\ntime_stop(4)\n`;
  expect(said(source("1W"))).toEqual(["<20주선> 위"]);
  expect(said(source("1M"))).toEqual(["<20달선> 위"]);
  expect(said(source("5m"))).toEqual(["<20봉선> 위"]);
});

test("조건 줄은 끝 글자의 받침에 맞춰 명사형이 된다", () => {
  expect(["높", "넘", "않", "이상이", "아니", "크", "오르", "내리", "들", "지났", "올라가", "내려가"].map(nominal)).toEqual(["높음", "넘음", "않음", "이상임", "아님", "큼", "오름", "내림", "듦", "지났음", "올라감", "내려감"]);
});

const PHRASES: ReadonlyArray<readonly [text: string, holds: (x: number, a: number) => boolean]> = [
  ["<14일> RSI가 <80>을 넘지 않음", (x, a) => !(x > a)],
  ["<14일> RSI <80>보다 높음", (x, a) => x > a],
  ["<14일> RSI가 <80> 이상이 아님", (x, a) => !(x >= a)],
  ["<14일> RSI가 <80> 이하가 아님", (x, a) => !(x <= a)],
  ["<14일> RSI가 <80> 이상임", (x, a) => x >= a],
  ["<14일> RSI가 <80> 이하임", (x, a) => x <= a],
  ["<14일> RSI가 <80>보다 낮지 않음", (x, a) => !(x < a)],
  ["<14일> RSI <80>보다 낮음", (x, a) => x < a],
];

const COMPARE: Record<string, (x: number, a: number) => boolean> = { ">": (x, a) => x > a, "<": (x, a) => x < a, ">=": (x, a) => x >= a, "<=": (x, a) => x <= a };

test.each(Object.keys(COMPARE).flatMap((op) => [[op, false], [op, true]] as const))("RSI %s 80 (not: %s) 줄은 값이 없을 때도 코드와 같은 뜻이다", (op, negated) => {
  const inner = `rsi(close, 14) ${op} 80`;
  const [sentence] = said(`buy(when=${negated ? `not (${inner})` : inner})\n`) as string[];
  const phrase = PHRASES.find(([written]) => written === sentence);
  expect(phrase, sentence).toBeDefined();
  for (const x of [79, 80, 81, Number.NaN]) expect(phrase![1](x, 80), `${sentence} x=${x}`).toBe(negated ? !COMPARE[op]!(x, 80) : COMPARE[op]!(x, 80));
});

test("종목끼리 견주는 >= 와 <= 도 값이 없으면 참이 되는 말을 쓰지 않는다", () => {
  expect(said("buy(when=close >= sma(close, 20))\n")).toEqual(["종가가 <20일선> 이상임"]);
  expect(said("buy(when=not (close > sma(close, 20) and value > 100))\n")).toEqual([["종가가 <20일선>보다 높지 않음 ×", "거래대금이 <100원>을 넘지 않음 ×"]]);
});

test.each([
  "not (bars_since(cross_up(close, sma(close, 20))) > 5)",
  "not (count(vi_count > 0, 20) >= 1)",
  "not cross_up(close, sma(close, 20))",
])("일어난 적이 없는 경우가 있는 부정은 코드로 둔다: %s", (condition) => {
  expect(said(`buy(when=${condition})\n`)[0]).toMatch(/^\{ \} not /);
});

test("or 안의 and는 한 줄에서 고로 잇는다", () => {
  expect(said("buy(when=close > open and volume > 0 or value > 0)\n")).toEqual([["종가가 시가보다 높고 거래량이 0주를 넘음 ×", "거래대금 0원 넘음"]]);
});

test("빼면 남은 and가 두 줄로 갈라지는 조건에는 빼기를 두지 않는다", () => {
  const [group] = read("buy(when=close > open and volume > 0 or value > 0)\n").buy.items;
  expect(group!.kind === "any" && group!.rows.map((row) => row.without)).toEqual(["buy(when=value > 0)\n", null]);
});

test("같은 이름을 두 번 정의하면 뒤의 정의로 앞의 호출을 말하지 않는다", () => {
  expect(said("def n():\n    return 5\nbuy(when=close > sma(close, n()))\ndef n():\n    return 60\n")[0]).toMatch(/^\{ \} /);
});

test("옮길 수 없는 식은 그 줄만 코드로 남고 나머지는 글이다", () => {
  expect(said("buy(when=close > open and 1 < rsi(close, 14) < 80 and (close if close > open else open) > 0)\n")).toEqual(["종가가 시가보다 높음 ×", "{ } 1 < rsi(close, 14) < 80 ×", "{ } (close if close > open else open) > 0 ×"]);
});

test("문장을 나눌 수 없게 해석이 멈춰도 매수 조건 원문을 한 줄로 보인다", () => {
  const source = 'strategy("x")\nnote = """(\n"""\nbuy(when=close > open and volume > 0)\n';
  expect(said(source)).toEqual(["{ } close > open and volume > 0"]);
});

test("블록 안의 매수는 블록 조건을 빠뜨리지 않게 요약 줄을 그대로 둔다", () => {
  const board = read("if 1 > 0:\n    buy(when=close > open)\n");
  expect(board.buy.items).toEqual([]);
  expect(board.buy.kept.map((line) => [line.head, plainText(line.parts).includes("종가가 시가보다 큼")])).toEqual([["매수", true]]);
  expect(board.buy.fill).toBeNull();
});

test("읽을 수 없는 청산이 있으면 넣자고 하지 않고 요약을 남긴다", () => {
  const board = read('strategy("a")\nbuy(when=close > sma(close, 20))\nstop_loss(4 + 4)\n');
  expect(board.absent).not.toContain("stop_loss");
  expect(board.exits.stop_loss).toBeUndefined();
  expect(board.kept.map((line) => line.head)).toEqual(["손절"]);
  expect(board.absent).toContain("take_profit");
});

test("주석과 따옴표 안의 청산 이름은 코드에 있는 것으로 치지 않는다", () => {
  expect(read('strategy("stop_loss(8)")\nbuy(when=close > sma(close, 20))\n# take_profit(20)\n').absent).toEqual(["stop_loss", "take_profit", "trailing_stop", "time_stop"]);
});

test("숫자는 코드의 값을 반올림하지 않고 음수는 빼기 기호로 쓴다", () => {
  const board = read("buy(when=close > sma(close, 5) * 1.00000001)\nstop_loss(8.12345)\n");
  expect(buyRows(board)).toEqual(["종가가 <5일선>의 <1.00000001배>보다 높음"]);
  expect(marked([board.exits.stop_loss!.part])).toBe("<8.12345%>");
  expect(said("buy(when=roc(close, 5) > -3)\n")).toEqual(["<5일> 상승률 <−3%>보다 높음"]);
});

test("조사는 괄호로 덧붙인 폭과 봉 단위가 아니라 바로 앞말에 맞춘다", () => {
  expect(said("buy(when=bb_lower(close, 20, 2) > close)\n")[0]).toContain("볼린저 아래 선(표준편차 <2배>)이 종가보다 높음");
  const waited = (period: string) => said(`strategy("전략", period="${period}")\nbuy(when=bars_since(cross_up(close, sma(close, 20))) < 3)\n`)[0];
  expect(waited("1W")).toContain("<3주>가 안 됐음");
  expect(waited("1D")).toContain("<3일>이 안 됐음");
});

test("첨자는 지난 봉의 값으로, 대입 연산과 여러 이름 담기는 담긴 값으로 말한다", () => {
  expect(said("buy(when=close > close[1])\n")).toEqual(["종가가 전날 종가보다 높음"]);
  expect(said("fast, slow = sma(close, 5), sma(close, 20)\nbuy(when=fast > slow)\n")).toEqual(["<5일선>이 <20일선>보다 높음"]);
  expect(said("level = sma(close, 20)\nlevel *= 1.1\nbuy(when=close > level)\n")).toEqual(["종가가 20일선의 1.1배보다 높음"]);
});

test.each([
  "fast, slow = ema(close, 5), ema(close, 20)",
  "fast = fast[1]",
  "fast, mid, slow = bb(close, 20, 2)",
  "fast += sma(close, 20)[1] / 2",
])("다시 담은 뒤에는 앞의 값으로 말하지 않는다: %s", (again) => {
  expect(said(`fast = sma(close, 5)\n${again}\nbuy(when=close > fast)\n`)[0]).not.toBe("5일선 위");
});

test("인수가 셋인 max는 일목 구름으로 말하지 않는다", () => {
  expect(said("buy(when=close > max(ichimoku_span_a(), ichimoku_span_b(), high))\n")[0]).toMatch(/^\{ \} /);
});

const timed = (buy: string, stop: string, period = "1D") => `strategy("x", period="${period}")\nbuy(when=close > sma(close, 20)${buy})\ntime_stop(${stop})\nstop_loss(8)\n`;
const AT = ', at="close"';

test.each([
  ["", "4", "다음날 시가", "<4일>", "open"],
  ["", '4, at="close"', "다음날 시가", "<4일>", "close"],
  [AT, "1", "신호일 종가", "<1일>", "open"],
  [AT, '1, at="close"', "신호일 종가", "<1일>", "close"],
  ["", '0, at="close"', "다음날 시가", "<0일>", "close"],
])("사는 때%s와 파는 때 %s를 칸으로 읽는다", (buy, stop, bought, held, at) => {
  const board = read(timed(buy, stop));
  expect(board.buy.fill?.text).toBe(bought);
  expect(marked([board.exits.time_stop!.part])).toBe(held);
  expect(board.holdAt).toBe(at);
});

test.each([
  ["1W", "신호 난 주 종가"],
  ["1M", "신호 난 달 종가"],
])("주봉·월봉(%s)은 그 단위로 말한다", (period, bought) => {
  expect(read(timed(AT, "1", period)).buy.fill?.text).toBe(bought);
});

const aside = (board: RuleBoard) => board.asides.map((line) => plainText(line.parts)).join(" ");

test("신호일 종가에 사면 어림값이라 하고 다음날 시가에 산다는 곁글은 뺀다", () => {
  const closed = read(timed(AT, '1, at="close"'));
  expect(closed.approximate).toBe(true);
  expect(aside(closed)).toContain("같은 종가에 판 돈으로는 그 종가에 새로 사지 않습니다.");
  const opened = read(timed("", "1"));
  expect(opened.approximate).toBe(false);
  expect(aside(opened)).not.toContain("시가에 합니다");
});

test.each([
  ['buy(when=close > sma(close, 20))\ntime_stop(5)\nrebalance(every="weekly", hold=close > open)\n'],
  ['strategy("x", period="5m")\nbuy(when=close > sma(close, 20))\ntime_stop(5)\n'],
])("분봉과 rebalance 전략은 사는 때 칸이 없다", (source) => {
  const board = read(source);
  expect(board.buy.fill).toBeNull();
  expect(board.holdAt).toBeNull();
  expect(marked([board.exits.time_stop!.part])).toMatch(/^<5[일봉]>$/);
  expect(aside(board)).toContain("시가에 합니다.");
});

test("글에 나오지 않는 param은 따로 알려 준다", () => {
  expect(read('n = param(3, 1, 5, step=1, label="안 씀")\nbuy(when=close > open)\n').unplaced).toEqual([0]);
});

const slotsOf = (board: RuleBoard) => partsOf(board).flatMap((part) => (part.kind === "number" && part.slot.kind === "literal" ? [{ ...part.slot, value: part.value }] : []));
const chipsOf = (board: RuleBoard) => partsOf(board).filter((part) => part.kind === "number").length;
const keysOf = (board: RuleBoard) => [...rowsOf(board.buy.items), ...board.sells].map((row) => row.key);

const TERNARY = "close > open if volume > 0 else close > 100";

test.each([
  ["buy 줄", `buy(when=not (${TERNARY}) and value > 1000)\n`],
  ["이름에 담은 buy 줄", `hot = ${TERNARY}\nbuy(when=not hot and value > 1000)\n`],
])("부정한 삼항식은 괄호로 싸서 같은 뜻의 코드로 둔다: %s", (_, source) => {
  const [row] = rowsOf(read(source).buy.items);
  expect(row!.code).toBe(`not (${TERNARY})`);
  expect(row!.alone).toContain(`buy(when=not (${TERNARY}))`);
});

test("부정한 삼항식의 sell 줄도 괄호로 싼다", () => {
  expect(read(`buy(when=close > open)\nsell(when=not (${TERNARY}))\n`).sells.map((row) => row.code)).toEqual([`not (${TERNARY})`]);
});

test(".shift(n)은 shift(x, n)처럼 읽고 나머지 조건과 종목 수·순위·비중이 남는다", () => {
  const board = read("r = roc(close, 60)\nbuy(when=close > highest(high, 60).shift(1) and close > sma(close, 60), rank=r, max_positions=3, size=size_volatility(20))\ntake_profit(20)\n");
  expect(buyRows(board)).toEqual(["<60일> 신고가 ×", "<60일선> 위 ×"]);
  expect(marked(board.buy.holding)).toBe("한 번에 <3종목>, 자리가 모자라면 60일 상승률 높은 것부터, 비중은 연 변동성 20%에 맞춤");
});

test("단항 +도 읽는다", () => {
  const board = read("buy(when=roc(close, 5) > +3 and volume > 100, max_positions=3)\nstop_loss(+8)\n");
  expect(buyRows(board)).toEqual(["<5일> 상승률 <3%>보다 높음 ×", "거래량 <100주> 넘음 ×"]);
  expect(marked(board.buy.holding)).toBe("한 번에 <3종목>");
  expect(marked([board.exits.stop_loss!.part])).toBe("<8%>");
});

test(".shift의 대상 이름을 정하는 줄도 코드 줄에 든다", () => {
  const [row] = rowsOf(read("top = highest(high, 60)\nbuy(when=close > top.shift(1) and close > open, max_positions=3)\n").buy.items);
  expect(row!.lines).toEqual([1, 2]);
});

test.each([
  ["바로 읽는 이름", "n = 5\ndef f():\n    return close / close[1] > n\nc = f()\nn = 20\nbuy(when=c and volume > 0)\n"],
  ["함수를 거쳐 읽는 이름", "n = 5\ndef g():\n    return close / close[1] > n\ndef f():\n    return g()\nc = f()\nn = 20\nbuy(when=c and volume > 0)\n"],
])("함수가 읽는 바깥 이름이 뒤에서 다시 정해지면 풀어 읽지 않는다: %s", (_, source) => {
  expect(rowsOf(read(source).buy.items)[0]!.alone).toBeNull();
});

test("함수를 부른 때의 이름을 정하는 줄도 코드 줄에 든다", () => {
  const [row] = rowsOf(read("def f():\n    return close / close[1] > lim\nlim = 3\nbuy(when=f() and volume > 0)\n").buy.items);
  expect(row!.lines).toEqual([1, 2, 3, 4]);
});

test("NFC와 NFD로 섞어 쓴 이름은 한 이름이라 두 곳에서 쓰면 빼기와 칩이 없다", () => {
  const source = `조건 = close > 100 and volume > 5\nbuy(when=조건 and close > open)\nsell(when=not ${"조건".normalize("NFD")})\n`;
  expect(said(source)).toEqual(["종가 100원보다 높음", "거래량 5주 넘음", "종가가 시가보다 높음 ×"]);
});

test("함수 안에서 부른 함수는 바깥 이름을 엔진처럼 읽는다", () => {
  const [row] = rowsOf(read("base = 100\ndef g():\n    return close > base\ndef f(base):\n    return g()\nbuy(when=f(5000) and volume > 0)\n").buy.items);
  expect(marked(row!.parts!)).toBe("종가 100원보다 높음");
});

test.each([
  "(close - open)[1] > 100",
  "(close - open).shift(1) > 100",
  "(close - open) * 2 > 100",
  "2 * (close + open) > 100",
  "sma(close - open, 5) > 100",
  "ema(high - low, 5) > 100",
  "stdev(high - low, 5) > 100",
  "close > open - (high - low)",
])("묶음이 사라지는 글은 만들지 않고 코드로 둔다: %s", (condition) => {
  expect(said(`buy(when=${condition})\n`)).toEqual([`{ } ${condition}`]);
});

test("묶음이 없는 지난 값의 식은 글로 말한다", () => {
  expect(said("buy(when=close[1] - open > 100)\n")).toEqual(["전날 종가에서 시가를 뺀 값 <100원>보다 높음"]);
});

test("CRLF 코드의 주석에 괄호가 있어도 조건 줄과 청산을 읽는다", () => {
  const board = read("buy(when=close > open and volume > 0) # 메모 (\r\nstop_loss(8)\r\n");
  expect(buyRows(board)).toHaveLength(2);
  expect(board.exits.stop_loss?.value).toBe(8);
});

test.each(["volume > 0", "value > 0", "program_net >= 0", "macd(close) > 0", "close - open > 0"])("값이 0이라 범위를 정할 수 없는 금액·기준값은 글자다: %s", (condition) => {
  expect(slotsOf(read(`buy(when=${condition})\n`))).toEqual([]);
});

test.each(EVERY_SOURCE)("%s의 숫자를 범위 끝과 0, 음수로 바꿔도 줄 key와 칩 수가 그대로다", (_, source) => {
  const board = read(source);
  const { located } = analyzed(source);
  const anchors = new Map(slotsOf(board).map((slot) => [slot.key, Number((slot.value * slot.scale).toPrecision(12))]));
  for (const slot of slotsOf(board))
    for (const value of [slot.low, slot.high, 0, -slot.value]) {
      const next = setLiteral(located, slot.range, Number((value * slot.scale).toPrecision(12)));
      const analysis = script.analyze(next.source);
      if (!analysis.ok) continue;
      const changed = ruleBoard(next.source, analysis.summary, locate(next.source, analysis.source), barUnitOf(periodIn(next) ?? "1D", analysis.strategy.minute ?? false), analysis.strategy.minute ?? false, anchors);
      expect([next.source, keysOf(changed), chipsOf(changed)]).toEqual([next.source, keysOf(board), chipsOf(board)]);
    }
});
