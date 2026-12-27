import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import type { ChartScriptInputs } from "../../chart/indicators/protocol";
import { indicatorLanguage } from "./indicatorLanguage";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

describe("지표 코드의 자동 완성", () => {
  const names = (source: string, word: string) => indicatorLanguage(script).complete(source, word).map((entry) => entry.name);

  it("재료와 함수를 한글 이름과 비슷한 말로 찾는다", () => {
    expect(names("plot(거래", "거래")).toEqual(["volume", "value", "obv", "foreign_broker_net"]);
    expect(names("plot(이평", "이평")).toContain("sma");
  });

  it("영어는 지표에서 쓸 수 있는 것만 찾는다", () => {
    expect(names("plot(sm", "sm")).toContain("sma");
    expect(names("plot(rank", "rank")).toEqual([]);
  });

  it("글자열과 주석 안에서는 단어를 잡지 않는다", () => {
    const { wordStart } = indicatorLanguage(script);
    expect(wordStart("plot(거래", 7)).toBe(5);
    expect(wordStart('plot(close, "거래', 15)).toBeNull();
    expect(wordStart("# 거래", 4)).toBeNull();
  });
});

describe("다른 종목과 분봉을 읽는 코드의 미리 보기", () => {
  it.each(['plot(symbol("000660", close), "그 종목")', 'plot(tf("5m", close), "5분")'])("%s의 사전 그림은 예시 자료로 값을 낸다", (source) => {
    const [series] = indicatorLanguage(script).runExample(source);
    expect(Array.from(series!.values).filter(Number.isFinite).length).toBeGreaterThan(100);
  });

  it("사전 그림은 배경·봉 색의 조건과 숫자를 적을 값을 낸다", () => {
    const series = indicatorLanguage(script).runExample('background(close > open, "배경")\nbar_color(close < open, "색")\nnumber(close > open, close, "값")');
    expect(series.map((one) => one.view)).toEqual(["background", "bar_color", "number"]);
    const [background, bars, written] = series;
    Array.from(background!.values).forEach((on, i) => expect(Number.isFinite(written!.values[i]!)).toBe(on === 1));
    expect(Array.from(bars!.values)).toContain(1);
  });

  it("아직 받지 않은 종목을 읽는 코드도 미리 보기의 줄별 값은 멈추지 않고 빈 값이다", () => {
    const bars = [100, 102, 101].map((c, i) => ({ t: 1_700_000_000 + i * 86_400, o: c, h: c, l: c, c, v: 1000 }));
    const inputs: ChartScriptInputs = { period: "D", symbol: "005930", bars, materials: {}, frames: {} };
    const steps = indicatorLanguage(script).trace('x = symbol("000660", close)\nplot(close - x, "차이")', {}, inputs);
    expect(steps.map((step) => [step.line, [...step.values].every(Number.isNaN)])).toEqual([[1, true], [2, true]]);
  });
});
