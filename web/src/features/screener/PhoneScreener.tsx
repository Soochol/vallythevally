import { useCallback, useMemo } from "react";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PhoneResultTable } from "./PhoneResultTable";
import { ScreenerPanel, type ScreenerSurface } from "./ScreenerPanel";
import type { ScreenerTableSlotProps } from "./ScreenerResults";

const renderPhoneScreenerTable = (props: ScreenerTableSlotProps) => (
  <PhoneResultTable
    screen={props.screen}
    asOf={props.asOf}
    collectionCompletedAt={props.collectionCompletedAt}
    rows={props.rows}
    selected={props.selected}
    fittedExtra={props.fittedExtra}
    sort={props.sort}
    diff={props.diff}
    onPurgeExited={props.onPurgeExited}
    onSort={props.onSort}
    onSelect={props.onSelect}
  />
);

export interface PhoneScreenerProps {
  readonly open: boolean;
  readonly onOpenStock: (
    symbol: SymbolCode,
    options?: {
      readonly context?: {
        readonly listSymbols?: readonly SymbolCode[];
        readonly previewName?: string;
        readonly previewPrice?: number;
        readonly previewChangeRate?: number;
      };
    },
  ) => void;
}

export function PhoneScreener({ open, onOpenStock }: PhoneScreenerProps) {
  const phoneSymbol = usePhoneShellStore((s) => s.symbol);
  const openStock = useCallback(
    (row: ScreenerRow, listSymbols: readonly SymbolCode[]) => {
      onOpenStock(row.symbol, {
        context: {
          listSymbols,
          previewName: row.name,
          previewPrice: row.close,
          previewChangeRate: row.changeRate ?? undefined,
        },
      });
    },
    [onOpenStock],
  );
  const surface = useMemo<ScreenerSurface>(
    () => ({
      selectedSymbol: phoneSymbol,
      fitColumns: false,
      onOpenStock: openStock,
      renderTable: renderPhoneScreenerTable,
    }),
    [phoneSymbol, openStock],
  );
  if (!open) return null;
  return (
    <div className="fixed inset-x-0 bottom-[calc(var(--phone-tabs-h)+var(--safe-bottom))] top-[var(--safe-top)] z-[var(--z-banner)] flex flex-col bg-bg pl-[var(--safe-left)] pr-[var(--safe-right)] phone-land:bottom-0 phone-land:left-[calc(var(--phone-tabs-h)+var(--safe-left))] phone-land:pb-[var(--safe-bottom)] phone-land:pl-0">
      <ScreenerPanel id={null} surface={surface} />
    </div>
  );
}
