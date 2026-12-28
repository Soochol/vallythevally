import { describe, expect, it } from "vitest";
import { barsOfLoopAt, highlightLine, offsetAt } from "./codeTokens";

const SOURCE = `strategy("가나", period="1D")
n = param(20, 5, 60, step=5, label="길이")
k = param(2.0, 1.0, 3.0)
buy(when=close > sma(close, n) * k)
`;

describe("코드 글자", () => {
  it("줄·칸 위치를 글자 위치로 바꾼다(한글은 한 칸)", () => {
    expect(SOURCE.slice(offsetAt(SOURCE, 1, 23), offsetAt(SOURCE, 1, 27))).toBe('"1D"');
    expect(SOURCE.slice(offsetAt(SOURCE, 2, 11), offsetAt(SOURCE, 2, 13))).toBe("20");
    expect(offsetAt(SOURCE, 99, 1)).toBe(SOURCE.length);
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
