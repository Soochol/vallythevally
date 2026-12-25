import { describe, expect, it } from "vitest";
import { resolveCardPriceView, type CardLivePrice } from "./MarketCard";

const LIVE: CardLivePrice = {
  price: 2650.12,
  change: 31.42,
  changeRate: 1.2,
  basePrice: 2618.7,
};

describe("resolveCardPriceView", () => {
  it("커서가 없으면 현재가와 등락을 보여 주고 시세가 없으면 대시를 보여 준다", () => {
    expect(resolveCardPriceView({ live: LIVE, isToday: true, hovered: false, hoveredLevel: null })).toEqual({
      priceText: "2,650.12",
      changeText: "+1.20% (+31.42)",
      tone: "up",
    });
    expect(resolveCardPriceView({ live: null, isToday: true, hovered: false, hoveredLevel: null })).toEqual({
      priceText: "—",
      changeText: "—",
      tone: "flat",
    });
  });

  it("오늘 커서가 올라가면 기준가 대비 등락과 색을 다시 계산하고 기준가가 0이면 0%로 처리한다", () => {
    expect(resolveCardPriceView({ live: LIVE, isToday: true, hovered: true, hoveredLevel: 2600 })).toEqual({
      priceText: "2,600.00",
      changeText: "−0.71% (−18.70)",
      tone: "down",
    });
    expect(
      resolveCardPriceView({
        live: { price: 10, change: 10, changeRate: 0, basePrice: 0 },
        isToday: true,
        hovered: true,
        hoveredLevel: 12,
      }),
    ).toEqual({
      priceText: "12.00",
      changeText: "0.00% (+12.00)",
      tone: "up",
    });
    expect(resolveCardPriceView({ live: null, isToday: true, hovered: true, hoveredLevel: 2640 })).toEqual({
      priceText: "2,640.00",
      changeText: "\u00a0",
      tone: "flat",
    });
    expect(resolveCardPriceView({ live: LIVE, isToday: true, hovered: true, hoveredLevel: null })).toEqual({
      priceText: "2,650.12",
      changeText: "+1.20% (+31.42)",
      tone: "up",
    });
  });

  it("기간 화면에서 커서가 올라가면 종가만 보여 주고 등락 자리는 빈칸으로 높이를 지킨다", () => {
    expect(resolveCardPriceView({ live: LIVE, isToday: false, hovered: true, hoveredLevel: 2580.5 })).toEqual({
      priceText: "2,580.50",
      changeText: "\u00a0",
      tone: "flat",
    });
    expect(resolveCardPriceView({ live: LIVE, isToday: false, hovered: true, hoveredLevel: null })).toEqual({
      priceText: "—",
      changeText: "\u00a0",
      tone: "flat",
    });
  });
});
