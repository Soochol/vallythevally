import { describe, expect, test } from "vitest";
import type { FinancialPoint } from "../../api/generated/FinancialPoint";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { IndicatorConfig } from "../settings";
import type { ThemeTokens } from "../theme";
import { cutFinancialsPage, filterFinancialPoints, FinancialIndicatorStore } from "./financialFamily";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;

function makePoint(year: number, bucket: number | null, value: number | null): FinancialPoint {
  return {
    businessYear: year,
    reportCode: "11011",
    status: value === null ? "unpublished" : "available",
    reason: null,
    value,
    reportedValue: null,
    period: { kind: "duration", start: `${year}-01-01`, end: `${year}-12-31` },
    priceBucket: bucket,
    basis: "CFS",
    currency: "KRW",
    inputs: [],
  };
}

function makePage(points: FinancialPoint[]): FinancialsPage {
  return {
    symbol: "005930",
    period: "Y",
    status: "ready",
    reason: null,
    failure: null,
    corpCode: null,
    fiscalMonth: 12,
    shareClass: null,
    shareClassReason: null,
    lastCheckedAt: null,
    lastAttemptAt: null,
    disclosureFailure: null,
    refreshVersion: 0,
    disclosureVersion: 0,
    latestCorrections: false,
    progress: { total: points.length, completed: points.length, failed: 0, pending: 0 },
    series: [{ metric: "revenue", points }],
  };
}

const REVENUE_CONFIG: IndicatorConfig = {
  id: "fin-rev",
  spec: { kind: "revenue" },
  panel: "p1",
  visible: true,
  style: { colors: ["ind-1"], width: 1 },
};

const COLLAPSED_PANEL = {
  index: 1,
  count: 2,
  collapsed: true,
};

describe("financialFamily cutoff 필터", () => {
  const t2023 = kst("2023-01-01T00:00:00");
  const t2024 = kst("2024-01-01T00:00:00");
  const t2025 = kst("2025-01-01T00:00:00");
  const points = [
    makePoint(2023, t2023, 100),
    makePoint(2024, t2024, 200),
    makePoint(2025, t2025, 999),
    makePoint(2026, null, 1234),
  ];

  test("filterFinancialPoints와 cutFinancialsPage는 maxTime 뒤의 priceBucket과 null bucket을 제외한다", () => {
    const page = makePage(points);
    expect(cutFinancialsPage(page, null)).toBe(page);
    expect(cutFinancialsPage(null, t2024)).toBeNull();
    expect(filterFinancialPoints(points, t2024).map((p) => p.businessYear)).toEqual([2023, 2024]);

    const cut = cutFinancialsPage(page, t2024)!;
    expect(cut.series[0]!.points.map((p) => p.businessYear)).toEqual([2023, 2024]);
  });

  test("availablePoints와 접힌 패널 row는 마지막 봉 시각 뒤의 공시를 노출하지 않는다", () => {
    const store = new FinancialIndicatorStore();
    store.update(makePage(points));
    const tokens = { text2: "text2", line: "line", upVol: "upVol", downVol: "downVol", ind: { "ind-1": "#A3E635" } } as unknown as ThemeTokens;

    expect(store.availablePoints("revenue", t2024)).toEqual([
      { t: t2023, v: 100 },
      { t: t2024, v: 200 },
    ]);

    const collapsedByTime = store.row(REVENUE_CONFIG, t2024, "Y", tokens, COLLAPSED_PANEL, false);
    expect(collapsedByTime.values).toEqual([{ text: "200 KRW", color: tokens.text2 }]);

    const collapsedWithMax = store.row(REVENUE_CONFIG, null, "Y", tokens, COLLAPSED_PANEL, false, t2023);
    expect(collapsedWithMax.values).toEqual([{ text: "100 KRW", color: tokens.text2 }]);
    expect(collapsedWithMax.detail?.reports).toHaveLength(1);
    expect(collapsedWithMax.detail?.reports[0]?.label).toContain("2023");
  });
});
