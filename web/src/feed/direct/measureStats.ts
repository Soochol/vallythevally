import type { MarketMeasureEntry, OrderMeasureEntry } from "../enginePort";

export const BASELINE_MAX_P99_MS = 17;

export const BUDGETS = {
  t1ToT2Ms: 1,
  t2ToT3IdleMs: 0.5,
  t2ToT3BurstMs: 4,
  t3ToT4Ms: 1,
  t4ToT5Ms: 2,
  t5ToT6Ms: 16.7,
  idleCodeMs: 4,
  loadedCodeMs: 8,
  paintMs: 20,
  orderExAuditMs: 20,
  orderWithAuditP50Ms: 5.3,
  orderWithAuditP99Ms: 14.5,
} as const;

export interface SeriesStats {
  readonly samples: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
}

export interface SegmentSummary {
  readonly t1ToT2: SeriesStats;
  readonly t2ToT3: SeriesStats;
  readonly t3ToT4: SeriesStats;
  readonly t4ToT5: SeriesStats;
  readonly t5ToT6: SeriesStats;
  readonly t1ToT5: SeriesStats;
  readonly t1ToT6: SeriesStats;
}

export interface OrderSummary {
  readonly samples: number;
  readonly auditRtt: SeriesStats;
  readonly markRtt: SeriesStats;
  readonly clickToSend: SeriesStats;
  readonly clickToSendExAudit: SeriesStats;
  readonly clickToResult: SeriesStats;
  readonly clickToResultExAudit: SeriesStats;
}

export interface VerdictFailure {
  readonly metric: string;
  readonly actualP99: number;
  readonly budgetP99: number;
  readonly recommendation: string;
}

export interface MeasurementVerdict {
  readonly baselineValid: boolean;
  readonly passed: boolean;
  readonly failures: readonly VerdictFailure[];
}

export function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index]!;
}

export function summarizeSeries(values: readonly number[]): SeriesStats {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50: round2(percentile(sorted, 0.5)),
    p95: round2(percentile(sorted, 0.95)),
    p99: round2(percentile(sorted, 0.99)),
  };
}

const round2 = (value: number): number => (Number.isFinite(value) ? Math.round(value * 100) / 100 : value);

export function dedupeFirstObservations(seen: readonly (readonly [number, number])[]): Map<number, number> {
  const first = new Map<number, number>();
  for (const [marker, at] of seen) {
    if (!Number.isFinite(marker) || !Number.isFinite(at) || first.has(marker)) continue;
    first.set(marker, at);
  }
  return first;
}

export function latenciesOf(seen: readonly (readonly [number, number])[], sentAt: ReadonlyMap<number, number>): number[] {
  const first = dedupeFirstObservations(seen);
  const out: number[] = [];
  for (const [marker, sent] of sentAt) {
    const at = first.get(marker);
    if (at !== undefined && at >= sent) out.push(at - sent);
  }
  return out;
}

export const isBaselineValid = (p99Ms: number): boolean => Number.isFinite(p99Ms) && p99Ms <= BASELINE_MAX_P99_MS;

export function extractMarketSegments(
  entries: readonly MarketMeasureEntry[],
  observedT6: ReadonlyMap<number, number>,
  kind: "book" | "trades",
  symbol: string,
  base: number,
  expectedMarkers: ReadonlySet<number>,
): SegmentSummary {
  const byMarker = new Map<number, MarketMeasureEntry>();
  for (const entry of entries) {
    for (const marker of entry.markers) {
      if (marker.kind !== kind || marker.symbol !== symbol) continue;
      if (marker.kind === "book") {
        const id = marker.totalAskQuantity - base;
        if (expectedMarkers.has(id) && !byMarker.has(id)) byMarker.set(id, entry);
      } else {
        for (const price of marker.prices) {
          const id = price - base;
          if (expectedMarkers.has(id) && !byMarker.has(id)) byMarker.set(id, entry);
        }
      }
    }
  }
  const t1ToT2: number[] = [];
  const t2ToT3: number[] = [];
  const t3ToT4: number[] = [];
  const t4ToT5: number[] = [];
  const t5ToT6: number[] = [];
  const t1ToT5: number[] = [];
  const t1ToT6: number[] = [];
  for (const [id, entry] of byMarker) {
    t1ToT2.push(Math.max(0, entry.t2 - entry.t1));
    t2ToT3.push(Math.max(0, entry.t3 - entry.t2));
    t3ToT4.push(Math.max(0, entry.t4 - entry.t3));
    t4ToT5.push(Math.max(0, entry.t5 - entry.t4));
    t1ToT5.push(Math.max(0, entry.t5 - entry.t1));
    const t6 = observedT6.get(id);
    if (t6 !== undefined) {
      t5ToT6.push(Math.max(0, t6 - entry.t5));
      t1ToT6.push(Math.max(0, t6 - entry.t1));
    }
  }
  return {
    t1ToT2: summarizeSeries(t1ToT2),
    t2ToT3: summarizeSeries(t2ToT3),
    t3ToT4: summarizeSeries(t3ToT4),
    t4ToT5: summarizeSeries(t4ToT5),
    t5ToT6: summarizeSeries(t5ToT6),
    t1ToT5: summarizeSeries(t1ToT5),
    t1ToT6: summarizeSeries(t1ToT6),
  };
}

export function summarizeOrderEntries(entries: readonly OrderMeasureEntry[]): OrderSummary {
  const auditRtt: number[] = [];
  const markRtt: number[] = [];
  const clickToSend: number[] = [];
  const clickToSendExAudit: number[] = [];
  const clickToResult: number[] = [];
  const clickToResultExAudit: number[] = [];
  for (const entry of entries) {
    if (entry.tClick === undefined || entry.tAuditStart === undefined || entry.tAuditEnd === undefined || entry.tMarkStart === undefined || entry.tMarkEnd === undefined || entry.tEngineSend === undefined) continue;
    const audit = Math.max(0, entry.tAuditEnd - entry.tAuditStart);
    const mark = Math.max(0, entry.tMarkEnd - entry.tMarkStart);
    const send = Math.max(0, entry.tEngineSend - entry.tClick);
    const result = Math.max(0, entry.tAppResult - entry.tClick);
    auditRtt.push(audit);
    markRtt.push(mark);
    clickToSend.push(send);
    clickToSendExAudit.push(Math.max(0, send - audit - mark));
    clickToResult.push(result);
    clickToResultExAudit.push(Math.max(0, result - audit - mark));
  }
  return {
    samples: clickToSendExAudit.length,
    auditRtt: summarizeSeries(auditRtt),
    markRtt: summarizeSeries(markRtt),
    clickToSend: summarizeSeries(clickToSend),
    clickToSendExAudit: summarizeSeries(clickToSendExAudit),
    clickToResult: summarizeSeries(clickToResult),
    clickToResultExAudit: summarizeSeries(clickToResultExAudit),
  };
}

function bottleneckRecommendation(segment: SegmentSummary): string {
  if (segment.t3ToT4.p99 > BUDGETS.t3ToT4Ms) return "t3→t4 건너기 예산 초과: FeedFrame 바이트 복사 없는 전달(§4 갈림 1)";
  if (segment.t4ToT5.p99 > BUDGETS.t4ToT5Ms) return "t4→t5 앱 처리 예산 초과: 그릴 차례에 맞춘 종목별 마지막 값 합치기(§4 갈림 2)";
  if (segment.t1ToT2.p99 > BUDGETS.t1ToT2Ms) return "t1→t2 엔진 해석 예산 초과: WASM 파싱/직렬화 점검";
  if (segment.t2ToT3.p99 > BUDGETS.t2ToT3BurstMs) return "t2→t3 모으기 예산 초과: 배처 창 조정 점검";
  return "t5→t6 그릴 차례 대기(화면 주사율/렌더 부하) 점검";
}

export function judgeMeasurement(input: {
  readonly baselineP99: number;
  readonly idle: readonly { readonly name: string; readonly segments: SegmentSummary }[];
  readonly loaded: readonly { readonly name: string; readonly segments: SegmentSummary }[];
  readonly orders: OrderSummary;
}): MeasurementVerdict {
  const baselineValid = isBaselineValid(input.baselineP99);
  const failures: VerdictFailure[] = [];
  if (!baselineValid) {
    failures.push({ metric: "측정 바닥 p99", actualP99: input.baselineP99, budgetP99: BASELINE_MAX_P99_MS, recommendation: "바닥 무효(>17ms): 장비 부하 정리 후 재측정" });
  }
  for (const item of input.idle) {
    if (item.segments.t1ToT5.p99 > BUDGETS.idleCodeMs) {
      failures.push({ metric: `${item.name} t1→t5`, actualP99: item.segments.t1ToT5.p99, budgetP99: BUDGETS.idleCodeMs, recommendation: bottleneckRecommendation(item.segments) });
    }
    if (item.segments.t1ToT6.p99 > BUDGETS.paintMs) {
      failures.push({ metric: `${item.name} t1→t6`, actualP99: item.segments.t1ToT6.p99, budgetP99: BUDGETS.paintMs, recommendation: bottleneckRecommendation(item.segments) });
    }
  }
  for (const item of input.loaded) {
    if (item.segments.t1ToT5.p99 > BUDGETS.loadedCodeMs) {
      failures.push({ metric: `${item.name} t1→t5`, actualP99: item.segments.t1ToT5.p99, budgetP99: BUDGETS.loadedCodeMs, recommendation: bottleneckRecommendation(item.segments) });
    }
    if (item.segments.t1ToT6.p99 > BUDGETS.paintMs) {
      failures.push({ metric: `${item.name} t1→t6`, actualP99: item.segments.t1ToT6.p99, budgetP99: BUDGETS.paintMs, recommendation: bottleneckRecommendation(item.segments) });
    }
  }
  if (input.orders.clickToSendExAudit.p99 > BUDGETS.orderExAuditMs) {
    failures.push({ metric: "주문 누름→엔진 전송(감사 제외)", actualP99: input.orders.clickToSendExAudit.p99, budgetP99: BUDGETS.orderExAuditMs, recommendation: "주문 경로 직렬화·서명·일지 쓰기 구간 점검" });
  }
  return { baselineValid, passed: baselineValid && failures.length === 0, failures };
}
