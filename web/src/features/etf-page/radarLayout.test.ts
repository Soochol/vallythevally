import { describe, expect, it } from "vitest";
import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import { computeRadarDomain, isRowInDomain } from "./radarLayout";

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

describe("radarLayout", () => {
  const buyRows236 = generateSyntheticRows("buy");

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
});
