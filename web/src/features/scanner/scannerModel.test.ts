import { describe, expect, test } from "vitest";
import type { RankingRow } from "../../api/generated/RankingRow";
import {
  classifyRow,
  formatScannerPrice,
  formatScannerRate,
  formatScannerScale,
  mergeScannerEvents,
  SCANNER_FILTERS,
  sortScannerEvents,
} from "./scannerModel";

function rowOf(figures: RankingRow["figures"], overrides?: Partial<RankingRow>): RankingRow {
  return {
    rank: 1,
    code: "005930",
    name: "삼성전자",
    listed: true,
    price: 70_000,
    changeRate: 3.25,
    figures,
    ...overrides,
  };
}

describe("scannerModel", () => {
  test("자료가 있는 신호만 필터와 분류에 남긴다", () => {
    expect(SCANNER_FILTERS.map((f) => f.id)).toEqual(["ALL", "VOL", "GAIN", "PROG"]);

    const vol = classifyRow(rowOf({ kind: "volumeSurge", surgeRate: 245.5, surgeVolume: 1_500_000, volume: 3_200_000 }));
    expect(vol?.signal).toBe("VOL");
    expect(vol?.signalLabel).toBe("거래급증");
    expect(vol?.detail).toContain("245.50%");

    const gain = classifyRow(rowOf({ kind: "movers", priceChange: 2_300, volume: 1_200_000 }));
    expect(gain?.signal).toBe("GAIN");
    expect(gain?.signalLabel).toBe("상승률");
    expect(gain?.detail).toContain("+2,300");

    const prog = classifyRow(rowOf({ kind: "netAmounts", net: 45_000_000_000, buy: 60_000_000_000, sell: 15_000_000_000 }));
    expect(prog?.signal).toBe("PROG");
    expect(prog?.signalLabel).toBe("프로그램");
    expect(prog?.detail).toContain("+450억");

    expect(classifyRow(rowOf({ kind: "turnover", turnoverRate: 12.5, volume: 5_000_000 }, { changeRate: 9.5 }))).toBeNull();
  });

  test("규모 서식은 거래량(주)과 거래대금·순매수(원)의 단위를 정확히 구분한다", () => {
    expect(formatScannerScale({ kind: "turnover", turnoverRate: 8.1, volume: 12_345_678 })).toEqual({
      label: "거래량",
      text: "1,235만",
      value: 12_345_678,
    });
    expect(formatScannerScale({ kind: "tradeAmount", tradeAmount: 123_400_000_000, volume: 1_500_000, placesGained: null })).toEqual({
      label: "거래대금",
      text: "1,234억",
      value: 123_400_000_000,
    });
    expect(formatScannerScale({ kind: "netAmounts", net: 123_400_000_000, buy: 200_000_000_000, sell: 76_600_000_000 })).toEqual({
      label: "순매수",
      text: "+1,234억",
      value: 123_400_000_000,
    });
  });

  test("null 현재가와 등락률은 대시로 표시하고 정렬에서 맨 뒤로 보낸다", () => {
    const missing = classifyRow(
      rowOf({ kind: "movers", priceChange: 0, volume: 100 }, { code: "000001", price: null, changeRate: null }),
    )!;
    const negative = classifyRow(
      rowOf({ kind: "movers", priceChange: -500, volume: 200 }, { code: "000002", price: 10_000, changeRate: -2.5 }),
    )!;
    const positive = classifyRow(
      rowOf({ kind: "movers", priceChange: 1_000, volume: 300 }, { code: "000003", price: 20_000, changeRate: 4.1 }),
    )!;

    expect(formatScannerPrice(missing.price)).toBe("—");
    expect(formatScannerRate(missing.changeRate)).toBe("—");
    expect(formatScannerPrice(positive.price)).toBe("20,000");
    expect(formatScannerRate(negative.changeRate)).toBe("−2.50%");

    expect(sortScannerEvents([missing, negative, positive], "rate", "desc").map((e) => e.code)).toEqual(["000003", "000002", "000001"]);
    expect(sortScannerEvents([missing, negative, positive], "rate", "asc").map((e) => e.code)).toEqual(["000002", "000003", "000001"]);
  });

  test("여러 순위 응답을 합칠 때 같은 종목은 먼저 나온 신호 하나로 유지한다", () => {
    const merged = mergeScannerEvents([
      [rowOf({ kind: "volumeSurge", surgeRate: 300, surgeVolume: 500_000, volume: 1_000_000 }, { code: "005930" })],
      [
        rowOf({ kind: "movers", priceChange: 1_000, volume: 1_000_000 }, { code: "005930" }),
        rowOf({ kind: "movers", priceChange: 2_000, volume: 2_000_000 }, { code: "000660", name: "SK하이닉스" }),
      ],
    ]);
    expect(merged.map((e) => `${e.code}:${e.signal}`)).toEqual(["005930:VOL", "000660:GAIN"]);
  });
});
