import { describe, expect, it } from "vitest";
import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import {
  computeRadarDomain,
  computeRadarLayout,
  findNearestRadarItem,
  formatRadarTick,
  isRowInDomain,
  placeRadarLabels,
  type RadarRect,
} from "./radarLayout";

function createRng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSyntheticRows(direction: EtfAccumulationDirection): EtfAccumulationRow[] {
  const sell = direction === "sell";
  const rand = createRng(sell ? 23 : 7);
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-9, 1 - rand()))) * Math.cos(6.2832 * rand());
  const counts = sell
    ? [11, 9, 8, 8, 7, 6, 6, 5, 5, 5, ...Array(10).fill(4), ...Array(16).fill(3), ...Array(40).fill(2), ...Array(112).fill(1)]
    : [14, 12, 11, 10, 9, 9, 8, 8, 7, 7, 6, 6, 6, 5, 5, ...Array(12).fill(4), ...Array(18).fill(3), ...Array(45).fill(2), ...Array(146).fill(1)];
  const top = sell ? 10 : 15;
  const cap = sell ? 0.6 : 2.4;

  const rows: EtfAccumulationRow[] = counts.map((count: number, index: number) => {
    const allEdge = count <= 2 ? rand() < 0.12 : count === 3 ? rand() < 0.08 : false;
    let medMag = index < top ? 0.1 + rand() * 0.45 : Math.min(cap, Math.max(0.011, 0.034 * Math.exp(0.85 * gauss())));
    if (!sell && index === 2) medMag = 0.95;
    if (!sell && count === 1 && index % 47 === 0) medMag = 1.3 + rand();
    if (index < top && index % 4 === 1) medMag = 0.04 + rand() * 0.06;
    const edge = allEdge ? count : count > 1 && rand() < (index < top ? 0.55 : 0.2) ? 1 + Math.floor(rand() * Math.min(2, count - 1)) : 0;
    const medianRealChange = allEdge ? null : sell ? -Math.min(0.97, medMag) : medMag;
    const p = sell ? 0.38 : 0.64;
    const state = () => (rand() < p ? ("above" as const) : ("below" as const));
    return {
      code: String(100000 + ((index * 3571 + (sell ? 77 : 13)) % 899999)).padStart(6, "0"),
      name: `종목${String(index + 1).padStart(3, "0")}`,
      buyingEtfCount: sell ? 0 : count,
      addedEtfCount: sell ? 0 : edge,
      increasedEtfCount: sell ? 0 : count - edge,
      sellingEtfCount: sell ? count : 0,
      removedEtfCount: sell ? edge : 0,
      decreasedEtfCount: sell ? count - edge : 0,
      medianRealChange,
      ma: { ma20: state(), ma60: state(), ma120: state() },
      contributors: [],
    };
  });

  const countOf = (row: EtfAccumulationRow) => (sell ? row.sellingEtfCount : row.buyingEtfCount);
  const edgeOf = (row: EtfAccumulationRow) => (sell ? row.removedEtfCount : row.addedEtfCount);
  return rows.toSorted(
    (a, b) => countOf(b) - countOf(a) || edgeOf(b) - edgeOf(a) || Math.abs(b.medianRealChange ?? 0) - Math.abs(a.medianRealChange ?? 0),
  );
}

function rectsOverlap(a: RadarRect, b: RadarRect): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function countOverlappingBubbles(items: readonly { cx: number; cy: number; r: number }[]): number {
  let overlaps = 0;
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]!;
      const b = items[j]!;
      if (Math.hypot(a.cx - b.cx, a.cy - b.cy) < a.r + b.r - 0.01) {
        overlaps += 1;
      }
    }
  }
  return overlaps;
}

describe("radarLayout", () => {
  const buyRows236 = generateSyntheticRows("buy");

  it("236행 합성 입력에서 Top 20은 20개, Top 50은 50개, 전체는 236개 좌표를 낸다", () => {
    expect(buyRows236).toHaveLength(236);
    const top20 = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "20", scale: "log", zoom: "all", brush: null });
    const top50 = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "50", scale: "log", zoom: "all", brush: null });
    const all = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "all", scale: "log", zoom: "all", brush: null });

    expect(top20.items).toHaveLength(20);
    expect(top20.bubbles).toHaveLength(20);
    expect(top20.dots).toHaveLength(0);

    expect(top50.items).toHaveLength(50);
    expect(top50.bubbles).toHaveLength(50);
    expect(top50.dots).toHaveLength(0);

    expect(all.items).toHaveLength(236);
    expect(all.bubbles).toHaveLength(20);
    expect(all.dots).toHaveLength(216);
  });

  it("버블끼리 겹친 쌍이 0이다 (Top 20 폭 520px·340px, Top 50 폭 400px)", () => {
    const top20Wide = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "20", scale: "log", zoom: "all", brush: null });
    const top20Narrow = computeRadarLayout(buyRows236, { direction: "buy", width: 340, limit: "20", scale: "log", zoom: "all", brush: null });
    const top50Mid = computeRadarLayout(buyRows236, { direction: "buy", width: 400, limit: "50", scale: "log", zoom: "all", brush: null });

    expect(countOverlappingBubbles(top20Wide.bubbles)).toBe(0);
    expect(countOverlappingBubbles(top20Narrow.bubbles)).toBe(0);
    expect(countOverlappingBubbles(top50Mid.bubbles)).toBe(0);
  });

  it("라벨은 8개 이하이고 라벨끼리·라벨과 다른 버블이 겹치지 않으며 선택 종목은 항상 라벨이 있다", () => {
    const layout = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "20", scale: "log", zoom: "all", brush: null });
    const selectedCode = layout.bubbles[14]!.row.code;
    const labels = placeRadarLabels(layout, selectedCode);

    expect(labels.length).toBeLessThanOrEqual(8);
    expect(labels.some((label) => label.code === selectedCode)).toBe(true);

    for (let i = 0; i < labels.length; i += 1) {
      for (let j = i + 1; j < labels.length; j += 1) {
        expect(rectsOverlap(labels[i]!.box, labels[j]!.box)).toBe(false);
      }
      for (const bubble of layout.bubbles) {
        if (bubble.row.code === labels[i]!.code) continue;
        const bubbleBox: RadarRect = {
          x1: bubble.cx - bubble.r,
          x2: bubble.cx + bubble.r,
          y1: bubble.cy - bubble.r,
          y2: bubble.cy + bubble.r,
        };
        expect(rectsOverlap(labels[i]!.box, bubbleBox)).toBe(false);
      }
    }

    const narrowLayout = computeRadarLayout(buyRows236, { direction: "buy", width: 340, limit: "20", scale: "log", zoom: "all", brush: null });
    const narrowLabels = placeRadarLabels(narrowLayout, narrowLayout.bubbles[10]!.row.code);
    expect(narrowLabels.length).toBeLessThanOrEqual(6);
    expect(narrowLabels.some((label) => label.code === narrowLayout.bubbles[10]!.row.code)).toBe(true);
  });

  it("96 백분위 밖 극단값은 축 끝 x에 고정되고 clip이 참이며, 극단값이 없으면 clip이 거짓이다", () => {
    const withOutlier = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "all", scale: "log", zoom: "all", brush: null });
    expect(withOutlier.fullDomain.clip).toBe(true);
    const maxEdgeX = withOutlier.xFor(withOutlier.viewDomain.x1);
    const clippedItems = withOutlier.items.filter((item) => item.clipped);
    expect(clippedItems.length).toBeGreaterThan(0);
    for (const item of clippedItems) {
      expect(item.tx).toBeCloseTo(maxEdgeX, 6);
    }

    const mildRows: EtfAccumulationRow[] = Array.from({ length: 30 }, (_, index) => ({
      code: String(200000 + index),
      name: `온건${index + 1}`,
      buyingEtfCount: 1 + (index % 5),
      addedEtfCount: 0,
      increasedEtfCount: 1 + (index % 5),
      sellingEtfCount: 0,
      removedEtfCount: 0,
      decreasedEtfCount: 0,
      medianRealChange: 0.02 + (index % 10) * 0.025,
      ma: { ma20: "above", ma60: "above", ma120: "above" },
      contributors: [],
    }));
    const noOutlier = computeRadarLayout(mildRows, { direction: "buy", width: 520, limit: "all", scale: "log", zoom: "all", brush: null });
    expect(noOutlier.fullDomain.clip).toBe(false);
    expect(noOutlier.items.every((item) => !item.clipped)).toBe(true);
  });

  it("로그 세로축에서 ETF 1개 띠 높이는 플롯의 25% 이상이고, 선형에서는 1/maxCount이다", () => {
    const logLayout = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "all", scale: "log", zoom: "all", brush: null });
    const linLayout = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "all", scale: "lin", zoom: "all", brush: null });
    const maxCount = Math.max(...buyRows236.map((row) => row.buyingEtfCount));

    const logBand1 = logLayout.yFor(0.5) - logLayout.yFor(1.5);
    const linBand1 = linLayout.yFor(0.5) - linLayout.yFor(1.5);

    expect(logBand1 / logLayout.plotH).toBeGreaterThanOrEqual(0.25);
    expect(linBand1 / linLayout.plotH).toBeCloseTo(1 / maxCount, 6);
  });

  it("구간 hi·dense·surge·new의 포함 판정이 배타·합집합 규칙을 지킨다", () => {
    const allDom = computeRadarDomain(buyRows236, "buy", "all", null);
    const hiDom = computeRadarDomain(buyRows236, "buy", "hi", null);
    const denseDom = computeRadarDomain(buyRows236, "buy", "dense", null);
    const surgeDom = computeRadarDomain(buyRows236, "buy", "surge", null);
    const newDom = computeRadarDomain(buyRows236, "buy", "new", null);

    const codes = (domain: ReturnType<typeof computeRadarDomain>) =>
      new Set(buyRows236.filter((row) => isRowInDomain(row, "buy", domain)).map((row) => row.code));

    const allSet = codes(allDom);
    const hiSet = codes(hiDom);
    const denseSet = codes(denseDom);
    const surgeSet = codes(surgeDom);
    const newSet = codes(newDom);

    expect(allSet.size).toBe(buyRows236.length);
    for (const code of denseSet) {
      expect(surgeSet.has(code)).toBe(false);
      expect(hiSet.has(code)).toBe(false);
      expect(newSet.has(code)).toBe(false);
    }
    for (const code of newSet) {
      expect(surgeSet.has(code)).toBe(false);
      expect(denseSet.has(code)).toBe(false);
    }

    const numericRows = buyRows236.filter((row) => row.medianRealChange !== null);
    const highCountLowMag = numericRows.filter((row) => row.buyingEtfCount >= 3 && row.medianRealChange! < 0.15).map((row) => row.code);
    const numericUnion = new Set([...denseSet, ...surgeSet, ...highCountLowMag]);
    expect(numericUnion.size).toBe(numericRows.length);
    expect(numericUnion.size + newSet.size).toBe(allSet.size);
  });

  it("같은 입력은 같은 출력을 내고 매도 방향은 절댓값으로 동일한 좌표를 낸다", () => {
    const first = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "20", scale: "log", zoom: "all", brush: null });
    const second = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "20", scale: "log", zoom: "all", brush: null });
    expect(first.items.map((item) => [item.row.code, item.cx, item.cy, item.r])).toEqual(
      second.items.map((item) => [item.row.code, item.cx, item.cy, item.r]),
    );

    const mirroredSellRows: EtfAccumulationRow[] = buyRows236.map((row) => ({
      ...row,
      buyingEtfCount: 0,
      addedEtfCount: 0,
      increasedEtfCount: 0,
      sellingEtfCount: row.buyingEtfCount,
      removedEtfCount: row.addedEtfCount,
      decreasedEtfCount: row.increasedEtfCount,
      medianRealChange: row.medianRealChange === null ? null : -row.medianRealChange,
    }));
    const sellLayout = computeRadarLayout(mirroredSellRows, { direction: "sell", width: 520, limit: "20", scale: "log", zoom: "all", brush: null });
    expect(sellLayout.items.map((item) => [item.row.code, item.cx, item.cy, item.r])).toEqual(
      first.items.map((item) => [item.row.code, item.cx, item.cy, item.r]),
    );
    expect(formatRadarTick(0.15, "buy")).toBe("+15%");
    expect(formatRadarTick(0.15, "sell")).toBe("-15%");
    expect(formatRadarTick(0, "sell")).toBe("0%");
  });

  it("선택 코드만 바뀌면 버블·점 좌표가 그대로이고 가장 가까운 점을 정확히 고른다", () => {
    const layout = computeRadarLayout(buyRows236, { direction: "buy", width: 520, limit: "all", scale: "log", zoom: "all", brush: null });
    const beforeCoords = layout.items.map((item) => ({ code: item.row.code, cx: item.cx, cy: item.cy }));

    const labelsA = placeRadarLabels(layout, layout.items[0]!.row.code);
    const labelsB = placeRadarLabels(layout, layout.items[18]!.row.code);
    const afterCoords = layout.items.map((item) => ({ code: item.row.code, cx: item.cx, cy: item.cy }));

    expect(afterCoords).toEqual(beforeCoords);
    expect(labelsA.some((label) => label.code === layout.items[0]!.row.code)).toBe(true);
    expect(labelsB.some((label) => label.code === layout.items[18]!.row.code)).toBe(true);

    const target = layout.bubbles[5]!;
    expect(findNearestRadarItem(layout.items, target.cx + 1, target.cy - 1, 14)?.row.code).toBe(target.row.code);
    expect(findNearestRadarItem(layout.items, -200, -200, 14)).toBeNull();
  });

  it("3,000행에서도 좌표가 유한하고 플롯 안이며 시간이 O(n²)로 늘지 않는다", () => {
    const base = generateSyntheticRows("buy");
    const many: EtfAccumulationRow[] = Array.from({ length: 3000 }, (_, index) => {
      const source = base[index % base.length]!;
      return { ...source, code: String(200000 + index), name: `확장${index}` };
    });
    const startedAt = performance.now();
    const layout = computeRadarLayout(many, { direction: "buy", width: 800, limit: "all", scale: "log", zoom: "all", brush: null });
    const elapsed = performance.now() - startedAt;

    expect(layout.items).toHaveLength(3000);
    expect(layout.dots.every((dot) => Number.isFinite(dot.cx) && Number.isFinite(dot.cy))).toBe(true);
    expect(layout.dots.every((dot) => dot.cy >= layout.top && dot.cy <= layout.bottom)).toBe(true);
    expect(elapsed).toBeLessThan(400);
  });
});
