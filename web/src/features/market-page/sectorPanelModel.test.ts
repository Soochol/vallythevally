import { describe, expect, it } from "vitest";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { pickSectorHighlights } from "./sectorPanelModel";

const makeSector = (code: string, changeRate: number, tradeValueEok = 1000): MarketOverviewSector => ({
  code,
  name: `업종 ${code}`,
  level: 100,
  changeRate,
  tradeValueEok,
  partOf: null,
});

describe("pickSectorHighlights", () => {
  it("빈 목록이면 빈 배열을 낸다", () => {
    expect(pickSectorHighlights([])).toEqual([]);
  });

  it("6개 이하일 때는 중복 없이 등락률 내림차순으로 전부 낸다", () => {
    const three = [makeSector("A", -1.2), makeSector("B", 2.4), makeSector("C", 0.5)];
    expect(pickSectorHighlights(three).map((s) => s.code)).toEqual(["B", "C", "A"]);

    const six = [
      makeSector("1", 0.1),
      makeSector("2", -3.0),
      makeSector("3", 4.2),
      makeSector("4", -0.5),
      makeSector("5", 1.8),
      makeSector("6", 2.9),
    ];
    const picked = pickSectorHighlights(six);
    expect(picked.map((s) => s.code)).toEqual(["3", "6", "5", "1", "4", "2"]);
    expect(new Set(picked.map((s) => s.code)).size).toBe(6);
  });

  it("7개 이상일 때는 등락률 위 3개와 아래 3개를 중복 없이 낸다", () => {
    const nine = [
      makeSector("1", 4.5),
      makeSector("2", 3.1),
      makeSector("3", 2.2),
      makeSector("4", 1.0),
      makeSector("5", 0.2),
      makeSector("6", -0.4),
      makeSector("7", -1.1),
      makeSector("8", -2.3),
      makeSector("9", -3.8),
    ];
    const picked = pickSectorHighlights(nine);
    expect(picked.map((s) => s.code)).toEqual(["1", "2", "3", "7", "8", "9"]);
    expect(new Set(picked.map((s) => s.code)).size).toBe(6);
  });
});
