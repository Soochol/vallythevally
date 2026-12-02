import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import type { SheetGroup } from "./compare";

const finite = (v: number | null): v is number => v !== null && Number.isFinite(v);
const percent = (v: number | null) => (finite(v) ? `${(v * 100).toFixed(1)}%` : "—");
const points = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v * 100).toFixed(1)}%p`;
const ratio = (v: number | null) => (finite(v) ? v.toFixed(2) : "—");

export interface Versus {
  key: string;
  label: string;
  text: string;
  dir: "up" | "down" | undefined;
}

const dirOf = (v: number | null) => (!finite(v) || v === 0 ? undefined : v > 0 ? "up" : "down");

export function versus(b: BacktestBenchmark): Versus[] {
  return [
    { key: "index", label: b.name, text: percent(b.totalReturn), dir: dirOf(b.totalReturn) },
    { key: "excess", label: "초과", text: points(b.excessReturn), dir: dirOf(b.excessReturn) },
    { key: "alpha", label: "알파", text: percent(b.alpha), dir: dirOf(b.alpha) },
    { key: "beta", label: "베타", text: ratio(b.beta), dir: undefined },
  ];
}

export function benchmarkGroup(b: BacktestBenchmark): SheetGroup {
  return {
    key: "benchmark",
    label: `벤치마크 · ${b.name}`,
    rows: [
      { key: "indexTotal", label: `${b.name} 수익률`, value: percent(b.totalReturn) },
      { key: "indexCagr", label: `${b.name} CAGR`, value: percent(b.cagr) },
      { key: "excess", label: "초과 수익", value: points(b.excessReturn) },
      { key: "alpha", label: "알파(연)", value: percent(b.alpha) },
      { key: "beta", label: "베타", value: ratio(b.beta) },
      { key: "correlation", label: "상관", value: ratio(b.correlation) },
      { key: "trackingError", label: "추적오차(연)", value: percent(b.trackingError) },
      { key: "informationRatio", label: "정보비율", value: ratio(b.informationRatio) },
      { key: "upCapture", label: "상승장 포착률", value: percent(b.upCapture) },
      { key: "downCapture", label: "하락장 포착률", value: percent(b.downCapture) },
    ],
  };
}
