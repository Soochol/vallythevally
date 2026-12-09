import type { FlowFrame, FlowPlotSpec } from "./types";

export function frameFromRows(rows: readonly { minute: number; main?: number | null; aux?: number | null; up?: number; down?: number; broken?: boolean }[]): FlowFrame {
  return {
    minutes: rows.map((row) => row.minute),
    main: rows.map((row) => row.main ?? null),
    aux: rows.map((row) => row.aux ?? null),
    up: rows.map((row) => row.up ?? 0),
    down: rows.map((row) => row.down ?? 0),
    breaks: rows.map((row) => row.broken ?? false),
  };
}

export const STRENGTH_SPEC: FlowPlotSpec = {
  baseline: 100,
  fillAroundBaseline: false,
  auxOnOwnScale: false,
  auxStyle: "thin",
  mainLabel: "누적",
  auxLabel: "5분",
  barsLabel: "매수/매도",
  formatValue: (value) => `${value.toFixed(1)}%`,
  formatAux: (value) => `${value.toFixed(1)}%`,
  formatBar: (value) => String(Math.round(value)),
};

export const NET_SPEC: FlowPlotSpec = {
  baseline: 0,
  fillAroundBaseline: true,
  auxOnOwnScale: true,
  auxStyle: "dashed",
  mainLabel: "누적",
  auxLabel: "가격",
  barsLabel: "증감",
  formatValue: (value) => String(Math.round(value)),
  formatAux: (value) => `${value.toFixed(2)}%`,
  formatBar: (value) => String(Math.round(value)),
};
