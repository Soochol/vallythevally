import { describe, expect, it } from "vitest";
import { findEntry, searchDictionary } from "./dictionary";

const names = (query: string) => searchDictionary(query).entries.map((entry) => entry.name);

describe("함수 사전 찾기", () => {
  it("영어 이름, 한국어 이름, 비슷한 말, 초성으로 찾는다", () => {
    expect(names("highest")[0]).toBe("highest");
    expect(names("최고값")[0]).toBe("highest");
    expect(names("신고가")[0]).toBe("highest");
    expect(names("ㅊㄱㄱ")[0]).toBe("highest");
    expect(names("골든크로스")).toEqual(["cross_up"]);
    expect(searchDictionary("골든크로스").recipes.map((entry) => entry.name)).toEqual(["golden-cross", "trend-fill"]);
    expect(names("평균")).toEqual(expect.arrayContaining(["sma", "ema", "wma"]));
  });

  it("이름이 맞는 것을 비슷한 말이나 설명만 맞는 것보다 앞에 놓는다", () => {
    expect(names("sum").slice(0, 1)).toEqual(["sum"]);
    expect(names("max")[0]).toBe("max");
    const found = names("기준선");
    expect(found[0]).toBe("ichimoku_base");
    const average = names("평균");
    expect(average.indexOf("sma")).toBeLessThan(average.indexOf("macd"));
  });

  it("지표에서 쓸 수 없는 이름은 이유와 함께 따로 돌려준다", () => {
    const found = searchDictionary("시가총액");
    expect(found.unavailable.map((entry) => entry.name)).toEqual(["market_cap"]);
    expect(found.unavailable[0]!.reason).toContain("서버 백테스트");
    expect(searchDictionary("손절").unavailable.map((entry) => entry.name)).toContain("stop_loss");
  });

  it("언어의 낱말로도 그 낱말을 담은 항목을 연다", () => {
    expect(findEntry("return")?.name).toBe("def");
    expect(findEntry("not")?.name).toBe("and·or·not");
    expect(findEntry("sma")?.kind).toBe("function");
  });
});
