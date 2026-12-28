import { type RefObject, useCallback, useMemo } from "react";
import type { Condition } from "../../api/generated/Condition";
import type { ScreenerExtraColumn } from "../../lib/screener";
import { densitySpec } from "../../persist/density";
import { useScreenerStore } from "../../stores/screener";
import { useDensity } from "../../stores/ui";
import { type Fitted, useFitted } from "../list/useFitted";
import { activeScreenerColumns, fitScreenerColumns, isPairRowColumn, type MatchedColumnSpan } from "./ScreenerColumnPicker";

export interface ResultColumnLayout {
  readonly fitToWidth: boolean;
  readonly pairRows: boolean;
  readonly matched: MatchedColumnSpan;
  readonly conditionColumnPx: number;
}

export function useResultColumns(panel: RefObject<HTMLElement | null>, conditions: readonly Condition[], { fitToWidth, pairRows, matched, conditionColumnPx }: ResultColumnLayout): Fitted<ScreenerExtraColumn> {
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const chosen = useMemo(
    () => activeScreenerColumns(conditions, extraColumns, hiddenAutoColumns).filter((column) => !(pairRows && isPairRowColumn(column))),
    [conditions, extraColumns, hiddenAutoColumns, pairRows],
  );
  const { winPadXPx: edgePx, rowFontPx } = densitySpec(useDensity());
  const fit = useCallback(
    (columns: readonly ScreenerExtraColumn[], width: number) => (fitToWidth ? fitScreenerColumns(columns, width, { edgePx, rowFontPx, matched, conditionColumnPx }) : columns),
    [edgePx, rowFontPx, matched, conditionColumnPx, fitToWidth],
  );
  return useFitted(panel, chosen, fit);
}
