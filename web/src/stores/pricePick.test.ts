import { describe, expect, test } from "vitest";
import { matchesPricePick, type PricePick } from "./pricePick";

const pick = (link: PricePick["link"], symbol: string): PricePick => ({
  seq: 1,
  symbol,
  link,
  price: 72400,
  sourceKind: "book",
});

describe("matchesPricePick", () => {
  test("같은 연동 색과 같은 종목이면 반영한다", () => {
    expect(matchesPricePick(pick("a", "005930"), "a", "005930")).toBe(true);
  });

  test("둘 다 연동 끔이고 같은 종목이면 반영한다", () => {
    expect(matchesPricePick(pick(null, "005930"), null, "005930")).toBe(true);
  });

  test("연동 색이 다르면 무시한다", () => {
    expect(matchesPricePick(pick("a", "005930"), "b", "005930")).toBe(false);
  });

  test("연동 끔과 색 있는 창 사이에는 무시한다", () => {
    expect(matchesPricePick(pick(null, "005930"), "a", "005930")).toBe(false);
    expect(matchesPricePick(pick("a", "005930"), null, "005930")).toBe(false);
  });

  test("종목이 다르면 연동 색이 같아도 무시한다", () => {
    expect(matchesPricePick(pick("a", "000660"), "a", "005930")).toBe(false);
  });

  test("대상 종목이 없으면 무시한다", () => {
    expect(matchesPricePick(pick("a", "005930"), "a", null)).toBe(false);
    expect(matchesPricePick(null, "a", "005930")).toBe(false);
  });
});
