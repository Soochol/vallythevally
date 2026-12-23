import type { Logical } from "lightweight-charts";
import { expect, test } from "vitest";
import { expectedPriceOverride, lastPriceColor, type LastPriceOverride, LastPriceTag } from "./lastPriceTag";

const TOKENS = { up: "#B61E31", down: "#1453BD", candleUp: "#F84B54", candleDown: "#3689F7", text2: "#4E5968" };

test("현재가 표시는 캔들색 대신 글자를 얹을 수 있는 방향색을 쓰고 선 모양의 색은 그대로 둔다", () => {
  expect(lastPriceColor(TOKENS.candleUp, TOKENS)).toBe(TOKENS.up);
  expect(lastPriceColor(TOKENS.candleDown, TOKENS)).toBe(TOKENS.down);
  expect(lastPriceColor("#16181C", TOKENS)).toBe("#16181C");
});

test.each([
  ["올랐으면 상승색", 500, TOKENS.candleUp],
  ["내렸으면 하락색", -500, TOKENS.candleDown],
  ["같으면 중립색", 0, TOKENS.text2],
])("예상체결가 태그는 전일 종가보다 %s", (_name, change, color) => {
  expect(expectedPriceOverride({ price: 70_000, change }, TOKENS)).toEqual({ price: 70_000, color, expected: true });
});

function tagOn({ override, hidden = false, lastBarIndex = 9 }: { readonly override: LastPriceOverride | null; readonly hidden?: boolean; readonly lastBarIndex?: number }) {
  const tag = new LastPriceTag({ text: String, textColor: () => "#fff", color: (color) => color, hidden: () => hidden, override: () => override });
  tag.attached({
    chart: { timeScale: () => ({ timeToIndex: () => lastBarIndex }) } as never,
    series: { dataByIndex: () => ({ time: 1 }), priceToCoordinate: (price: number) => price / 1000, lastValueData: () => ({ noData: false, price: 70_000, color: "#000" }) } as never,
  });
  tag.updateAllViews();
  return tag;
}

const expected: LastPriceOverride = { price: 90_000, color: "#000", expected: true };
const scaleOf = (tag: LastPriceTag) => tag.autoscaleInfo(0 as Logical, 12 as Logical)?.priceRange ?? null;

test("예상체결가 태그는 글자 끝에 *를 붙이고, 틱 복기 값에는 붙이지 않는다", () => {
  expect(tagOn({ override: expected }).priceAxisViews()[0]!.text()).toBe("90000*");
  expect(tagOn({ override: { ...expected, expected: false } }).priceAxisViews()[0]!.text()).toBe("90000");
  expect(tagOn({ override: null }).priceAxisViews()[0]!.text()).toBe("70000");
});

test("마지막 봉이 보이는 동안에만 가격 눈금 범위에 예상체결가를 넣는다", () => {
  expect(scaleOf(tagOn({ override: expected }))).toEqual({ minValue: 90_000, maxValue: 90_000 });
  expect(scaleOf(tagOn({ override: expected, lastBarIndex: 13 }))).toBeNull();
  expect(scaleOf(tagOn({ override: expected, hidden: true }))).toBeNull();
  expect(scaleOf(tagOn({ override: { ...expected, expected: false } }))).toBeNull();
  expect(scaleOf(tagOn({ override: null }))).toBeNull();
});
