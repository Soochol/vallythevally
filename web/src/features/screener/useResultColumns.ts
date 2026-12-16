import { type RefObject, useCallback, useMemo } from "react";
import type { Condition } from "../../api/generated/Condition";
import type { ScreenerExtraColumn } from "../../lib/screener";
import { densitySpec } from "../../persist/density";
import { useScreenerStore } from "../../stores/screener";
import { useDensity } from "../../stores/ui";
import { type Fitted, useFitted } from "../list/useFitted";
import { activeScreenerColumns, fitScreenerColumns, isPairRowColumn } from "./ScreenerColumnPicker";

export interface ResultColumnLayout {
  readonly fitToWidth: boolean;
  readonly pairRows: boolean;
}

export function useResultColumns(panel: RefObject<HTMLElement | null>, conditions: readonly Condition[], { fitToWidth, pairRows }: ResultColumnLayout): Fitted<ScreenerExtraColumn> {
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const chosen = useMemo(
    () => activeScreenerColumns(conditions, extraColumns, hiddenAutoColumns).filter((column) => !(pairRows && isPairRowColumn(column))),
    [conditions, extraColumns, hiddenAutoColumns, pairRows],
  );
  const edgePx = densitySpec(useDensity()).winPadXPx;
  const fit = useCallback(
    (columns: readonly ScreenerExtraColumn[], width: number) => (fitToWidth ? fitScreenerColumns(columns, width, edgePx) : columns),
    [edgePx, fitToWidth],
  );
  return useFitted(panel, chosen, fit);
}
