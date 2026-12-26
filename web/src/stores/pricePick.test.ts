import { describe, expect, test } from "vitest";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { matchesPricePick, type PriceRoute } from "./pricePick";

const route = (link: PriceRoute["link"], symbol: string | null): PriceRoute => ({ link, symbol: symbol as SymbolCode | null });

describe("matchesPricePick", () => {
  test("같은 연동 그룹과 같은 종목이면 반영한다", () => {
    expect(matchesPricePick(route("a", "005930"), route("a", "005930"))).toBe(true);
  });

  test("둘 다 연동 끔이고 같은 종목이면 반영한다", () => {
    expect(matchesPricePick(route(null, "005930"), route(null, "005930"))).toBe(true);
  });

  test("연동 그룹이 다르면 무시한다", () => {
    expect(matchesPricePick(route("a", "005930"), route("b", "005930"))).toBe(false);
  });

  test("연동 끔과 색 있는 창 사이에는 무시한다", () => {
    expect(matchesPricePick(route(null, "005930"), route("a", "005930"))).toBe(false);
    expect(matchesPricePick(route("a", "005930"), route(null, "005930"))).toBe(false);
  });

  test("종목이 다르면 연동 그룹이 같아도 무시한다", () => {
    expect(matchesPricePick(route("a", "000660"), route("a", "005930"))).toBe(false);
  });

  test("대상 종목이 없으면 무시한다", () => {
    expect(matchesPricePick(route("a", "005930"), route("a", null))).toBe(false);
    expect(matchesPricePick(route(null, null), route(null, null))).toBe(false);
  });
});
