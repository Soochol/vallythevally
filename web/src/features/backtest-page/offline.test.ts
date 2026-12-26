import { describe, expect, it } from "vitest";
import { DEFAULT_SOURCE } from "./defaultSource";
import { diffLines, EXAMPLES, interpret } from "./offline";

const changedLines = (before: string, after: string) => diffLines(before, after).filter((l) => l.kind !== "same");

describe("0층 오프라인 해석기", () => {
  it("예시 문장마다 매수 조건이 있는 새 전략을 만든다", () => {
    for (const example of EXAMPLES) {
      const result = interpret(example, DEFAULT_SOURCE, "new");
      expect(result.ok, `${example}: ${result.unread.join(", ")}`).toBe(true);
      expect(result.unread).toEqual([]);
      expect(result.source).toMatch(/^strategy\(/);
      expect(result.source).toMatch(/\nbuy\(when=c1/);
    }
    const first = interpret(EXAMPLES[0]!, "", "new");
    expect(first.understood).toEqual(["손절 8%", "60일 신고가 돌파", "거래대금이 20일 평균의 2배 넘음"]);
    expect(first.source).toContain("c1 = close > shift(highest(high, 60), 1)\nc2 = value > sma(value, 20) * 2\n");
    expect(first.source).toContain("buy(when=c1 and c2, max_positions=10)\nstop_loss(8)\n");
  });

  it("고치기 문장은 해당 줄만 바꾼다", () => {
    const expected: Record<string, Array<[string, string]>> = {
      "10일선 이탈 손절 추가해줘": [["add", 'sell(when=cross_down(close, sma(close, 10)), label="10일선 이탈")']],
      "5일선 이탈 손절 추가해줘": [],
      "손절 10%로 바꿔줘": [["del", "stop_loss(8)"], ["add", "stop_loss(10)"]],
      "익절 20% 추가": [["del", "take_profit(20)"], ["add", "take_profit(20)"]],
      "손절 빼줘": [["del", "stop_loss(8)"]],
      "트레일링 스톱 12%": [["add", "trailing_stop(12)"]],
    };
    for (const [sentence, lines] of Object.entries(expected)) {
      const result = interpret(sentence, DEFAULT_SOURCE, "edit");
      expect(result.ok, sentence).toBe(true);
      const changed = changedLines(DEFAULT_SOURCE, result.source).map((l) => [l.kind, l.text]);
      if (sentence === "익절 20% 추가") expect(result.source).toBe(DEFAULT_SOURCE);
      else expect(changed, sentence).toEqual(lines);
    }
    const one = (sentence: string) => changedLines(DEFAULT_SOURCE, interpret(sentence, DEFAULT_SOURCE, "edit").source);
    expect(one("최대 3종목").map((l) => l.kind)).toEqual(["del", "add"]);
    expect(one("최대 3종목")[1]!.text).toContain("max_positions=3, size=size_equal())");
    expect(one("주봉으로 바꿔줘")[1]!.text).toBe('strategy("60일 신고가 돌파", period="1W", capital=100_000_000)');
    expect(one("RSI 70 이하 조건 추가")[1]!.text).toContain("buy(when=breakout(n) and busy and trend and (rsi(close, 14) <= 70), rank=");
    expect(one("RSI(7) 25 미만 조건 추가")[1]!.text).toContain("and (rsi(close, 7) < 25)");
  });

  it("못 읽은 부분이 있으면 알리고 코드를 바꾸지 않는다", () => {
    const partly = interpret("손절 10%로 하고 달 모양이 보름달이면", DEFAULT_SOURCE, "edit");
    expect(partly.ok).toBe(false);
    expect(partly.source).toBe(DEFAULT_SOURCE);
    expect(partly.unread).toEqual(["달", "모양이", "보름달이면"]);
    const nothing = interpret("아무 뜻 없는 말", DEFAULT_SOURCE, "new");
    expect(nothing.ok).toBe(false);
    expect(nothing.source).toBe(DEFAULT_SOURCE);
    const exitsOnly = interpret("손절 5%", DEFAULT_SOURCE, "new");
    expect(exitsOnly.ok).toBe(false);
    expect(exitsOnly.unread[0]).toContain("매수 조건");
    const noBuy = interpret("RSI 30 이하 조건 추가", "stop_loss(5)\n", "edit");
    expect(noBuy.ok).toBe(false);
    expect(noBuy.unread[0]).toContain("buy(when=…)");
  });

  it("줄 단위 차이는 같은 줄을 남기고 더하고 뺀 줄만 표시한다", () => {
    expect(diffLines("a\nb\nc\n", "a\nx\nc\nd\n")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "x" },
      { kind: "same", text: "c" },
      { kind: "add", text: "d" },
    ]);
  });
});

describe("종가에 사고파는 코드", () => {
  it("보유 봉 수를 고쳐도 at을 지키고 buy의 at 뒤에 조건과 종목 수를 넣는다", () => {
    const source = 'buy(when=close > open, at="close")\ntime_stop(3, at="close")  # 사흘\n';
    expect(interpret("5일 보유", source, "edit").source).toBe('buy(when=close > open, at="close")\ntime_stop(5, at="close")  # 사흘\n');
    expect(interpret("RSI 70 이하 조건 추가", source, "edit").source).toContain('buy(when=close > open and (rsi(close, 14) <= 70), at="close")');
    expect(interpret("최대 3종목", source, "edit").source).toContain('buy(when=close > open, at="close", max_positions=3)');
  });

  it("여러 줄로 쓴 보유 기간은 숫자만 바꾸고 주석 속 괄호에 멈추지 않는다", () => {
    const source = 'buy(when=close > open)\ntime_stop(  # 닷새 (기본)\n    3, at="close")\n';
    expect(interpret("5일 보유", source, "edit").source).toBe('buy(when=close > open)\ntime_stop(  # 닷새 (기본)\n    5, at="close")\n');
  });
});
