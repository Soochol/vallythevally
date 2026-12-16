import type { RefObject } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartController } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { useWindowReplayKey } from "./scope";
import { useChartReplayFills } from "./useChartReplayFills";

interface ChartReplayFillsProps {
  readonly ctl: RefObject<ChartController | null>;
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
}

function ActiveChartReplayFills({ ctl, cellId, symbol, period }: ChartReplayFillsProps) {
  useChartReplayFills(ctl, cellId, symbol, period);
  return null;
}

export function ChartReplayFills(props: ChartReplayFillsProps) {
  return useWindowReplayKey(props.cellId, props.symbol) === null ? null : <ActiveChartReplayFills {...props} />;
}
