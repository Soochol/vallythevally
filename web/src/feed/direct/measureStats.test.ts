import { describe, expect, test } from "vitest";
import type { MarketMeasureEntry, OrderMeasureEntry } from "../enginePort";
import {
  BASELINE_MAX_P99_MS,
  dedupeFirstObservations,
  extractMarketSegments,
  isBaselineValid,
  judgeMeasurement,
  latenciesOf,
  percentile,
  summarizeOrderEntries,
  summarizeSeries,
} from "./measureStats";

describe("성능 측정 도우미", () => {
  test("중복 표시 관측은 마커당 첫 시각만 남기고 표본 수를 전송 수와 맞춘다", () => {
    const seen: [number, number][] = [
      [1, 105],
      [1, 120],
      [1, 140],
      [2, 208],
      [Number.NaN, 300],
      [2, 225],
      [3, 309],
    ];
    const deduped = dedupeFirstObservations(seen);
    expect([...deduped]).toEqual([
      [1, 105],
      [2, 208],
      [3, 309],
    ]);
    const sent = new Map<number, number>([
      [1, 100],
      [2, 200],
      [3, 300],
    ]);
    expect(latenciesOf(seen, sent)).toEqual([5, 8, 9]);
  });

  test("감사 제외 구간은 의도 왕복과 보냄 시작 표시 왕복을 모두 뺀다 (Q251)", () => {
    const orders: OrderMeasureEntry[] = [
      { key: "k1", tClick: 1000, tWorker: 1001, tAuditStart: 1002, tAuditEnd: 1012, tMarkStart: 1013, tMarkEnd: 1019, tEngineSend: 1020, tAppResult: 1030 },
      { key: "k2", tClick: 2000, tWorker: 2001, tAuditStart: 2002, tAuditEnd: 2008, tEngineSend: 2010, tAppResult: 2020 },
    ];
    const summary = summarizeOrderEntries(orders);
    expect(summary.samples).toBe(1);
    expect(summary.markRtt.p99).toBe(6);
    expect(summary.auditRtt.p99).toBe(10);
    expect(summary.clickToSend.p99).toBe(20);
    expect(summary.clickToSendExAudit.p99).toBe(4);
    expect(summary.clickToResultExAudit.p99).toBe(14);
  });

  test("백분위 계산은 정렬된 값의 p50·p95·p99를 내고 빈 입력은 NaN이다", () => {
    expect(Number.isNaN(percentile([], 0.5))).toBe(true);
    const values = Array.from({ length: 100 }, (_, index) => 100 - index);
    expect(summarizeSeries(values)).toEqual({ samples: 100, p50: 50, p95: 95, p99: 99 });
  });

  test("바닥 p99가 17ms를 넘거나 비정상 값이면 무효 회차로 판정한다", () => {
    expect(isBaselineValid(16.99)).toBe(true);
    expect(isBaselineValid(BASELINE_MAX_P99_MS)).toBe(true);
    expect(isBaselineValid(17.01)).toBe(false);
    expect(isBaselineValid(Number.NaN)).toBe(false);
  });

  test("시장 구간 t1~t6와 주문 감사 분리 시간을 계산하고 예산 초과 시 갈림을 가리킨다", () => {
    const marketEntries: MarketMeasureEntry[] = [
      { t1: 100, t2: 100.4, t3: 100.6, t4: 101.0, t5: 101.8, markers: [{ kind: "book", symbol: "005930", totalAskQuantity: 1_001 }] },
      { t1: 140, t2: 140.5, t3: 140.8, t4: 141.3, t5: 142.1, markers: [{ kind: "book", symbol: "005930", totalAskQuantity: 1_002 }] },
      { t1: 145, t2: 145.5, t3: 145.8, t4: 146.3, t5: 147.1, markers: [{ kind: "book", symbol: "005930", totalAskQuantity: 1_002 }] },
    ];
    const observed = new Map<number, number>([
      [1, 110],
      [2, 152],
    ]);
    const segments = extractMarketSegments(marketEntries, observed, "book", "005930", 1_000, new Set([1, 2]));
    expect(segments.t1ToT5.samples).toBe(2);
    expect(segments.t1ToT6.samples).toBe(2);
    expect(segments.t1ToT2.p99).toBe(0.5);
    expect(segments.t1ToT5.p99).toBe(2.1);
    expect(segments.t1ToT6.p99).toBe(12);

    const orders: OrderMeasureEntry[] = [
      { key: "k1", tClick: 1000, tWorker: 1002, tAuditStart: 1003, tAuditEnd: 1023, tMarkStart: 1023, tMarkEnd: 1023, tEngineSend: 1028, tAppResult: 1035 },
      { key: "k2", tClick: 2000, tWorker: 2001, tAuditStart: 2002, tAuditEnd: 2012, tMarkStart: 2012, tMarkEnd: 2012, tEngineSend: 2016, tAppResult: 2020 },
    ];
    const orderSummary = summarizeOrderEntries(orders);
    expect(orderSummary.samples).toBe(2);
    expect(orderSummary.auditRtt.p99).toBe(20);
    expect(orderSummary.clickToSendExAudit.p99).toBe(8);

    const ok = judgeMeasurement({ baselineP99: 12, idle: [{ name: "idle", segments }], loaded: [{ name: "loaded", segments }], orders: orderSummary });
    expect(ok).toEqual({ baselineValid: true, passed: true, failures: [] });

    const slowPort: MarketMeasureEntry[] = [
      { t1: 100, t2: 100.3, t3: 100.5, t4: 104.0, t5: 105.0, markers: [{ kind: "book", symbol: "005930", totalAskQuantity: 1_001 }] },
    ];
    const slowSegments = extractMarketSegments(slowPort, new Map([[1, 115]]), "book", "005930", 1_000, new Set([1]));
    const bad = judgeMeasurement({ baselineP99: 12, idle: [{ name: "idle", segments: slowSegments }], loaded: [], orders: orderSummary });
    expect(bad.passed).toBe(false);
    expect(bad.failures[0]?.recommendation).toContain("FeedFrame");
  });
});
