import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { ForeignBrokerSeriesPoint } from "../../api/generated/ForeignBrokerSeriesPoint";
import {
  applyLiveBrokersToPoints,
  buildForeignBrokerFlowSeries,
  buildForeignBrokerSeries,
  isForeignBrokerName,
  resolveForeignNetQty,
  top5ForeignNetQty,
} from "./foreignBrokerFlow";

const mkSnap = (t: number, foreignEstNetQty?: number): FeedBrokers => ({
  t,
  buys: [
    { code: "036", name: "모건스탠리", qty: 5000, qtyChange: 100 },
    { code: "001", name: "키움증권", qty: 8000, qtyChange: 200 },
  ],
  sells: [
    { code: "042", name: "UBS", qty: 1200, qtyChange: 50 },
    { code: "002", name: "미래에셋", qty: 3000, qtyChange: 100 },
  ],
  foreignEstNetQty,
});

describe("foreignBrokerFlow", () => {
  it("sums foreign brokers from 0F top-5 and prefers FID 267 in auto/fid261 mode", () => {
    const snap = mkSnap(1795737900, 12500);
    expect(top5ForeignNetQty(snap)).toBe(3800);
    expect(resolveForeignNetQty(snap, "top5")).toBe(3800);
    expect(resolveForeignNetQty(snap, "fid261")).toBe(12500);
    expect(resolveForeignNetQty(snap, "auto")).toBe(12500);
    expect(resolveForeignNetQty(mkSnap(1795737900), "auto")).toBe(3800);
  });

  it("recognizes Korean alias and whitespace variants of foreign broker names", () => {
    expect(isForeignBrokerName("모간스탠리")).toBe(true);
    expect(isForeignBrokerName("유비에스증권")).toBe(true);
    expect(isForeignBrokerName("H S B C")).toBe(true);
    expect(isForeignBrokerName("C.L.S.A 증권")).toBe(true);
    expect(isForeignBrokerName("소시에테제네랄")).toBe(true);
    expect(isForeignBrokerName("키움증권")).toBe(false);
  });

  it("buckets snapshots and resets per-bucket delta across KST day boundaries", () => {
    const d1t1 = Math.floor(Date.parse("2026-11-26T09:05:10+09:00") / 1000);
    const d1t2 = Math.floor(Date.parse("2026-11-26T09:06:10+09:00") / 1000);
    const d2t1 = Math.floor(Date.parse("2026-11-27T09:00:10+09:00") / 1000);
    const series = buildForeignBrokerSeries([mkSnap(d1t1, 1000), mkSnap(d1t2, 2600), mkSnap(d2t1, 400)], "1m", "auto");
    expect(series).toHaveLength(3);
    expect(series[0]!.cumNetQty).toBe(1000);
    expect(series[0]!.deltaQty).toBe(1000);
    expect(series[1]!.cumNetQty).toBe(2600);
    expect(series[1]!.deltaQty).toBe(1600);
    expect(series[2]!.cumNetQty).toBe(400);
    expect(series[2]!.deltaQty).toBe(400);
  });

  it("builds bar-aligned flow series with live updates and source switching", () => {
    const t1 = Math.floor(Date.parse("2026-11-27T09:00:00+09:00") / 1000);
    const t2 = t1 + 60;
    const bars: Bar[] = [
      { t: t1, o: 100, h: 101, l: 99, c: 100, v: 100 },
      { t: t2, o: 100, h: 102, l: 100, c: 101, v: 200 },
    ];
    const points = new Map<number, ForeignBrokerSeriesPoint>();
    applyLiveBrokersToPoints(points, mkSnap(t1 + 5, 1000), "1m");
    applyLiveBrokersToPoints(points, mkSnap(t2 + 5, 2500), "1m");

    const autoSeries = buildForeignBrokerFlowSeries(bars, points, t2, { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" });
    expect(autoSeries.bar.map((p) => p.v)).toEqual([1000, 1500]);
    expect(autoSeries.cum.map((p) => p.v)).toEqual([1000, 2500]);

    const top5Series = buildForeignBrokerFlowSeries(bars, points, t2, { kind: "foreignBrokerFlow", view: "lineOscillator", source: "top5", displayMode: "both" });
    expect(top5Series.bar.map((p) => p.v)).toEqual([3800, 0]);
    expect(top5Series.cum.map((p) => p.v)).toEqual([3800, 3800]);
  });

  it("avoids fake delta spikes when a bar omits FID 267 in auto or fid261 mode", () => {
    const t0 = Math.floor(Date.parse("2026-11-27T09:00:00+09:00") / 1000);
    const t1 = t0 + 60;
    const t2 = t0 + 120;
    const bars: Bar[] = [
      { t: t0, o: 100, h: 101, l: 99, c: 100, v: 100 },
      { t: t1, o: 100, h: 101, l: 99, c: 100, v: 100 },
      { t: t2, o: 100, h: 101, l: 99, c: 100, v: 100 },
    ];
    const points = new Map<number, ForeignBrokerSeriesPoint>([
      [t0, { t: t0, foreignEstNetQty: 50_000, top5ForeignNetQty: 2_000 }],
      [t1, { t: t1, top5ForeignNetQty: 2_100 }],
      [t2, { t: t2, foreignEstNetQty: 50_200, top5ForeignNetQty: 2_200 }],
    ]);

    const autoSeries = buildForeignBrokerFlowSeries(bars, points, null, { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" });
    expect(autoSeries.bar.map((p) => p.v)).toEqual([50_000, 0, 200]);
    expect(autoSeries.cum.map((p) => p.v)).toEqual([50_000, 50_000, 50_200]);

    const fid261Series = buildForeignBrokerFlowSeries(bars, points, null, { kind: "foreignBrokerFlow", view: "lineOscillator", source: "fid261", displayMode: "both" });
    expect(fid261Series.bar).toEqual([
      { t: t0, v: 50_000 },
      { t: t2, v: 200, break: true },
    ]);
    expect(fid261Series.cum).toEqual([
      { t: t0, v: 50_000 },
      { t: t2, v: 50_200, break: true },
    ]);
  });

  it("하루 중간부터 그리면 첫 봉은 그 앞 자료와의 차이만 막대로 그린다", () => {
    const t0 = Math.floor(Date.parse("2026-11-09T09:00:00+09:00") / 1000);
    const points = new Map([1_000, 1_800, 2_100].map((qty, i) => [t0 + i * 60, { t: t0 + i * 60, foreignEstNetQty: qty, top5ForeignNetQty: 0 }]));
    const bars = [1, 2].map((i) => ({ t: t0 + i * 60, o: 1, h: 1, l: 1, c: 1, v: 1 }));
    const series = buildForeignBrokerFlowSeries(bars, points, null, { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" });
    expect(series.bar.map((p) => p.v)).toEqual([800, 300]);
    expect(series.cum.map((p) => p.v)).toEqual([1_800, 2_100]);
  });
});
