import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import { formatPercent, formatPoints, formatRatio, type SheetGroup } from "./compare";

interface Measure {
  key: string;
  label: (name: string) => string;
  read: (b: BacktestBenchmark) => number | null;
  format: (v: number | null) => string;
}

const points = (v: number | null) => (v === null ? "—" : formatPoints(v));

const MEASURES: Measure[] = [
  { key: "indexTotal", label: (name) => `${name} 수익률`, read: (b) => b.totalReturn, format: formatPercent },
  { key: "indexCagr", label: (name) => `${name} 한 해 수익률`, read: (b) => b.cagr, format: formatPercent },
  { key: "excess", label: () => "초과 수익", read: (b) => b.excessReturn, format: points },
  { key: "alpha", label: () => "알파(연)", read: (b) => b.alpha, format: formatPercent },
  { key: "beta", label: () => "베타", read: (b) => b.beta, format: formatRatio },
  { key: "correlation", label: () => "상관", read: (b) => b.correlation, format: formatRatio },
  { key: "trackingError", label: () => "추적오차(연)", read: (b) => b.trackingError, format: formatPercent },
  { key: "informationRatio", label: () => "정보비율", read: (b) => b.informationRatio, format: formatRatio },
  { key: "upCapture", label: () => "상승장 포착률", read: (b) => b.upCapture, format: formatPercent },
  { key: "downCapture", label: () => "하락장 포착률", read: (b) => b.downCapture, format: formatPercent },
];

const INDEX_ONLY = new Set(["indexTotal", "indexCagr"]);

export const indexOnly = (group: SheetGroup): SheetGroup => ({ ...group, rows: group.rows.filter((row) => INDEX_ONLY.has(row.key)) });

export function benchmarkGroup(b: BacktestBenchmark): SheetGroup {
  return { key: "benchmark", label: `벤치마크 · ${b.name}`, rows: MEASURES.map((measure) => ({ key: measure.key, label: measure.label(b.name), value: measure.format(measure.read(b)) })) };
}
