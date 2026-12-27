import { describe, expect, it } from "vitest";
import { barsOfLoopAt, highlightLine, locate, offsetAt, periodIn, setParamValue, setPeriod, setStart, startFor, startIn } from "./codeText";

const SOURCE = `strategy("가나", period="1D")
n = param(20, 5, 60, step=5, label="길이")
k = param(2.0, 1.0, 3.0)
buy(when=close > sma(close, n) * k)
`;

const located = () =>
  locate(SOURCE, {
    strategy: { line: 1, col: 1, endLine: 1, endCol: 28 },
    period: { line: 1, col: 23, endLine: 1, endCol: 27 },
    params: [
      { id: 0, name: "n", label: "길이", value: 20, low: 5, high: 60, step: 5, at: { line: 2, col: 11, endLine: 2, endCol: 13 } },
      { id: 1, name: "k", label: null, value: 2, low: 1, high: 3, step: null, at: { line: 3, col: 11, endLine: 3, endCol: 14 } },
    ],
  });

describe("코드 글자", () => {
  it("줄·칸 위치를 글자 위치로 바꾼다(한글은 한 칸)", () => {
    expect(SOURCE.slice(offsetAt(SOURCE, 1, 23), offsetAt(SOURCE, 1, 27))).toBe('"1D"');
    expect(SOURCE.slice(offsetAt(SOURCE, 2, 11), offsetAt(SOURCE, 2, 13))).toBe("20");
    expect(offsetAt(SOURCE, 99, 1)).toBe(SOURCE.length);
  });

  it("param 기본값만 바꾸고 뒤따르는 위치를 옮긴다", () => {
    const once = setParamValue(located(), 0, 125);
    expect(once.source).toContain("n = param(125, 5, 60");
    const twice = setParamValue(once, 1, 2.5);
    expect(twice.source).toContain("k = param(2.5, 1.0, 3.0)");
    expect(twice.source).toContain("buy(when=close > sma(close, n) * k)");
    expect(twice.params.map((p) => p.value)).toEqual([125, 2.5]);
    const back = setParamValue(twice, 0, 20);
    expect(back.source).toBe(SOURCE.replace("param(2.0,", "param(2.5,"));
  });

  it("주기는 있으면 바꾸고, 없으면 strategy에 넣고, strategy도 없으면 맨 앞에 쓴다", () => {
    const weekly = setPeriod(located(), "1W");
    expect(weekly.source.split("\n")[0]).toBe('strategy("가나", period="1W")');
    expect(periodIn(weekly)).toBe("1W");
    expect(setParamValue(weekly, 0, 30).source).toContain("n = param(30, 5, 60");

    const plain = 'strategy("가")\nbuy(when=close > open)\n';
    const inserted = setPeriod(locate(plain, { strategy: { line: 1, col: 1, endLine: 1, endCol: 14 }, period: null, params: [] }), "1M");
    expect(inserted.source).toBe('strategy("가", period="1M")\nbuy(when=close > open)\n');
    expect(periodIn(inserted)).toBe("1M");

    const bare = "buy(when=close > open)\n";
    const prepended = setPeriod(locate(bare, { strategy: null, period: null, params: [] }), "1Y");
    expect(prepended.source).toBe('strategy("내 전략", period="1Y")\nbuy(when=close > open)\n');
    expect(periodIn(prepended)).toBe("1Y");
  });

  it("구문 강조는 글자를 빠뜨리지 않고 종류를 나눈다", () => {
    const line = 'buy(when=rsi(close, 14) < 30 and not x)  # 메모 "x"';
    const tokens = highlightLine(line);
    expect(tokens.map((t) => t.text).join("")).toBe(line);
    const kind = (text: string) => tokens.find((t) => t.text === text)?.kind;
    expect([kind("buy"), kind("rsi"), kind("14"), kind("and"), kind("x")]).toEqual(["strategy", "builtin", "number", "keyword", "plain"]);
    expect(tokens.at(-1)).toEqual({ kind: "comment", text: '# 메모 "x"' });
    expect(highlightLine('label="5일선"').map((t) => t.kind)).toEqual(["plain", "plain", "string"]);
  });

  it("시작일은 있으면 바꾸고, 없으면 strategy 끝에 넣고, 전체로 두면 다른 인자를 남긴 채 지운다", () => {
    const from = setStart(located(), "2020-01-02");
    expect(from.source.split("\n")[0]).toBe('strategy("가나", period="1D", start="2020-01-02")');
    expect(startIn(from)).toBe("2020-01-02");
    expect(setPeriod(from, "1W").source.split("\n")[0]).toBe('strategy("가나", period="1W", start="2020-01-02")');
    const moved = setStart(from, "2023-05-01");
    expect(moved.source.split("\n")[0]).toBe('strategy("가나", period="1D", start="2023-05-01")');
    const whole = setStart(moved, null);
    expect(whole.source).toBe(SOURCE);
    expect(startIn(whole)).toBeNull();
    const middle = setStart(locate('strategy("x", start="2020-01-02", capital=1000)\nbuy(when=close > open)\n', { params: [], strategy: { line: 1, col: 1, endLine: 1, endCol: 48 }, period: null }), null);
    expect(middle.source.split("\n")[0]).toBe('strategy("x", capital=1000)');
    expect(startFor(5, "2026-12-02")).toBe("2021-12-02");
    expect(startFor(3, "2028-02-29")).toBe("2025-02-28");
    expect(startFor(null, "2026-12-02")).toBeNull();
  });

  it("여러 줄에 끝 쉼표가 있는 strategy에는 쉼표 뒤 다음 줄에 넣고, 주석 속 start는 없는 것으로 본다", () => {
    const multi = 'strategy(\n    "x",\n    period="1W",\n)\nbuy(when=close > open)\n';
    const at = (text: string) => locate(text, { params: [], strategy: { line: 1, col: 1, endLine: 4, endCol: 2 }, period: null });
    expect(setStart(at(multi), "2021-12-02").source).toBe('strategy(\n    "x",\n    period="1W",\n    start="2021-12-02",\n)\nbuy(when=close > open)\n');
    const commented = 'strategy(\n    "x",\n    # start="2015-01-01",\n)\nbuy(when=close > open)\n';
    expect(startIn(at(commented))).toBeNull();
    expect(setStart(at(commented), "2021-12-02").source).toBe('strategy(\n    "x",\n    start="2021-12-02",\n    # start="2015-01-01",\n)\nbuy(when=close > open)\n');
    const oneLine = locate('strategy("x", )\nbuy(when=close > open)\n', { params: [], strategy: { line: 1, col: 1, endLine: 1, endCol: 16 }, period: null });
    expect(setStart(oneLine, "2021-12-02").source.split("\n")[0]).toBe('strategy("x", start="2021-12-02", )');
  });
});

describe("봉 반복 색칠", () => {
  const colored = (line: string, own?: ReadonlySet<string>) => highlightLine(line, own).filter((token) => token.kind !== "plain").map((token) => `${token.kind}:${token.text}`);

  it("`for … in bars:`의 for·in·bars와 값 없음 na를 낱말로 칠한다", () => {
    expect(colored("for bar in bars:")).toEqual(["keyword:for", "keyword:in", "keyword:bars"]);
    expect(colored("    for b in bars :")).toEqual(["keyword:for", "keyword:in", "keyword:bars"]);
    expect(colored("평균, 오름 = na, False")).toEqual(["keyword:na", "keyword:False"]);
  });

  it("반복 줄의 bars만 반복 문법으로 본다", () => {
    expect(barsOfLoopAt("    for bar in bars:")).toBe(15);
    expect(barsOfLoopAt("time_stop(bars=5)")).toBeUndefined();
    expect(barsOfLoopAt("bars = 1")).toBeUndefined();
  });

  it("반복 줄 밖의 bars와 사용자가 이름으로 쓴 na는 칠하지 않는다", () => {
    expect(colored("plot(sma(close, bars))", new Set(["bars"])).map((token) => token.split(":")[1])).toEqual(["plot", "sma", "close"]);
    expect(colored("s = bars + 1")).toEqual(["number:1"]);
    expect(colored("plot(close + na)", new Set(["na"])).map((token) => token.split(":")[1])).toEqual(["plot", "close"]);
    expect(colored("for bar in bars:", new Set(["bars"]))).toEqual(["keyword:for", "keyword:in", "keyword:bars"]);
  });
});
