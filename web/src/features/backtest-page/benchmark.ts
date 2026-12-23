import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import { direction, formatPercent, formatPoints, formatRatio, type SheetGroup } from "./compare";

interface Measure {
  key: string;
  label: (name: string) => string;
  read: (b: BacktestBenchmark) => number | null;
  format: (v: number | null) => string;
  versus?: { label: (name: string) => string; directed: boolean };
}

const points = (v: number | null) => (v === null ? "—" : formatPoints(v));

const MEASURES: Measure[] = [
  { key: "indexTotal", label: (name) => `${name} 수익률`, read: (b) => b.totalReturn, format: formatPercent, versus: { label: (name) => name, directed: true } },
  { key: "indexCagr", label: (name) => `${name} 한 해 수익률`, read: (b) => b.cagr, format: formatPercent },
  { key: "excess", label: () => "초과 수익", read: (b) => b.excessReturn, format: points, versus: { label: () => "초과", directed: true } },
  { key: "alpha", label: () => "알파(연)", read: (b) => b.alpha, format: formatPercent, versus: { label: () => "알파", directed: true } },
  { key: "beta", label: () => "베타", read: (b) => b.beta, format: formatRatio, versus: { label: () => "베타", directed: false } },
  { key: "correlation", label: () => "상관", read: (b) => b.correlation, format: formatRatio },
  { key: "trackingError", label: () => "추적오차(연)", read: (b) => b.trackingError, format: formatPercent },
  { key: "informationRatio", label: () => "정보비율", read: (b) => b.informationRatio, format: formatRatio },
  { key: "upCapture", label: () => "상승장 포착률", read: (b) => b.upCapture, format: formatPercent },
  { key: "downCapture", label: () => "하락장 포착률", read: (b) => b.downCapture, format: formatPercent },
];

export interface Versus {
  key: string;
  label: string;
  text: string;
  dir: "up" | "down" | undefined;
}

export function versus(b: BacktestBenchmark): Versus[] {
  return MEASURES.flatMap((measure) => {
    if (!measure.versus) return [];
    const value = measure.read(b);
    return [{ key: measure.key, label: measure.versus.label(b.name), text: measure.format(value), dir: measure.versus.directed ? direction(value) : undefined }];
  });
}

const INDEX_ONLY = new Set(["indexTotal", "indexCagr"]);

export const indexOnly = (group: SheetGroup): SheetGroup => ({ ...group, rows: group.rows.filter((row) => INDEX_ONLY.has(row.key)) });

export function benchmarkGroup(b: BacktestBenchmark): SheetGroup {
  return { key: "benchmark", label: `벤치마크 · ${b.name}`, rows: MEASURES.map((measure) => ({ key: measure.key, label: measure.label(b.name), value: measure.format(measure.read(b)) })) };
}
