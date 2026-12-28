import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import { accept, caretPosition, nameAt, prefixAt } from "./completion";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

describe("언어 서비스 WASM", () => {
  it("진단·요약·서식·자동 완성·설명을 돌려준다", () => {
    const bad = script.analyze("import os\nbuy(when=close > open)\n");
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics[0]).toMatchObject({ line: 1, col: 1, category: "blocked" });
    const good = script.analyze("buy(when=close > open)\nstop_loss(8)\n");
    expect(good.ok && good.summary.map((l) => l.text)).toEqual(["매수: 종가가 시가보다 큼일 때 다음 봉 시가에 산다. 최대 10종목, 같은 비중.", "손절: 평균 단가보다 8% 내리면 판다.", "비용: 기본값(수수료 0.015%, 슬리피지 0.1%, 거래세 0%)."]);
    expect(script.formatSource("x=sma( close,5 )\n")).toEqual({ ok: true, text: "x = sma(close, 5)\n" });
    expect(script.complete("", "cross").map((e) => e.name)).toEqual(["cross_up", "cross_down"]);
    expect(script.describe("", "atr")).toMatchObject({ signature: "atr(n=14)", kind: "function" });
    expect(script.describe("", "없음")).toBeNull();
  });
});

describe("PR 14 문법", () => {
  it("tf·rank_top·universe·for·if를 읽고 요약한다", () => {
    const source = [
      'strategy("주봉 추세 상위")',
      'universe(markets="kospi", exclude="etf,spac", where=value > 1e9)',
      "n = param(3, 1, 5, step=1)",
      "score = close * 0",
      "for k in range(1, 4):",
      "    score = score + roc(close, k * 5)",
      "if n > 2:",
      "    line = sma(close, 20)",
      "else:",
      "    line = sma(close, 5)",
      'buy(when=rank_top(score, 10) and close > tf("1W", sma(close, 10)) and close > line)',
      "",
    ].join("\n");
    const analysis = script.analyze(source);
    expect(analysis.ok).toBe(true);
    const texts = analysis.ok ? analysis.summary.map((l) => l.text) : [];
    expect(texts[1]).toBe("대상: 코스피, etf·spac 제외, 그날 거래대금이 1000000000보다 큼인 종목만.");
    expect(texts[2]).toContain("그날 ");
    expect(texts[2]).toContain("지난 주봉 기준");
    const status = script.analyze('universe(exclude="managed")\nbuy(when=close > open)\n');
    expect(!status.ok && status.diagnostics[0]).toMatchObject({ category: "blocked" });
  });
});

describe("tf 밖에서 만든 변수", () => {
  it("인수에 계열이 없는 함수를 담은 변수도 고칠 자리와 방법을 알려 준다", () => {
    const analysis = script.analyze('x = atr(3)\nbuy(when=tf("1W", close - x) > 0)\n');
    expect(!analysis.ok && analysis.diagnostics).toMatchObject([{ line: 2, col: 19, message: expect.stringContaining("안에서 계열을 직접 쓰세요") }]);
    expect(script.analyze('buy(when=tf("1W", close - atr(3)) > 0)\n').ok).toBe(true);
  });
});

describe("PR 15 문법", () => {
  it("추가 매수·분할 익절·리스크 사이징·리밸런싱을 읽고 요약한다", () => {
    const source = [
      "buy(when=close > open, size=size_risk(2, atr(14) * 2))",
      "add_position(when=close > shift(close, 1), size=0.5, max_adds=2)",
      "take_profit(10, portion=0.5)",
      'rebalance(every="monthly", hold=close > sma(close, 20))',
      "",
    ].join("\n");
    const analysis = script.analyze(source);
    expect(analysis.ok).toBe(true);
    const texts = analysis.ok ? analysis.summary.map((l) => l.text) : [];
    expect(texts[0]).toContain("자산의 2%를 1주 위험");
    expect(texts[1]).toBe("추가 매수: 보유 중 종가가 전 봉 종가보다 큼이면 다음 봉 시가에 첫 진입 수량의 50%를 더 산다. 최대 2번.");
    expect(texts[2]).toBe("분할 익절: 평균 단가보다 10% 오르면 남은 수량의 50%를 판다.");
    expect(texts[3]).toContain("리밸런싱: 매달 마지막 봉에");
  });
});

describe("자동 완성 도우미", () => {
  const entry = (name: string, kind: "function" | "series") => ({ name, kind, signature: name, doc: "" });

  it("캐럿 앞 이름 조각과 캐럿에 걸친 이름을 찾는다", () => {
    expect(prefixAt("x = sm", 6)).toBe("sm");
    expect(prefixAt("x = 1 +", 7)).toBe("");
    expect(nameAt("y = shift(close, 1)", 6)).toBe("shift");
    expect(caretPosition("ab\ncde", 5)).toEqual({ line: 2, col: 2 });
  });

  it("고른 이름으로 조각을 바꾸고 함수면 여는 괄호를 붙인다", () => {
    expect(accept("x = sm", 6, entry("sma", "function"))).toEqual({ source: "x = sma(", caret: 8 });
    expect(accept("x = cl + 1", 6, entry("close", "series"))).toEqual({ source: "x = close + 1", caret: 9 });
    expect(accept("x = sm(close, 5)", 6, entry("sma", "function"))).toEqual({ source: "x = sma(close, 5)", caret: 7 });
  });
});
