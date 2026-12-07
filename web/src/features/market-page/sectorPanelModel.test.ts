import { describe, expect, it } from "vitest";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { rankSectors } from "./sectorPanelModel";

const makeSector = (
  code: string,
  changeRate: number,
  tradeValueEok = 1000,
  partOf: string | null = null,
): MarketOverviewSector => ({
  code,
  name: `업종 ${code}`,
  level: 100,
  changeRate,
  tradeValueEok,
  partOf,
});

describe("rankSectors", () => {
  it("빈 목록이면 빈 결과와 0을 낸다", () => {
    expect(rankSectors([])).toEqual({ items: [], maxAbsRate: 0 });
  });

  it("전부를 등락률 내림차순으로 정렬하고 동률이면 거래대금 내림차순으로 둔다", () => {
    const input = [
      makeSector("A", -1.2, 500),
      makeSector("B", 1.5, 400),
      makeSector("C", 1.5, 900),
      makeSector("D", -3.4, 200),
      makeSector("E", 0.0, 1200),
    ];
    const ranked = rankSectors(input);
    expect(ranked.items.map((sector) => sector.code)).toEqual(["C", "B", "E", "A", "D"]);
    expect(ranked.maxAbsRate).toBe(3.4);
  });

  it("업종이 많아도 자르지 않고 전부를 남긴다", () => {
    const thirty = Array.from({ length: 30 }, (_, idx) =>
      makeSector(String(idx + 1).padStart(3, "0"), (idx - 15) * 0.25, (idx + 1) * 100),
    );
    const ranked = rankSectors(thirty);
    expect(ranked.items).toHaveLength(30);
    expect(ranked.items[0]!.code).toBe("030");
    expect(ranked.items.at(-1)!.code).toBe("001");
    expect(ranked.maxAbsRate).toBe(3.75);
  });
});
