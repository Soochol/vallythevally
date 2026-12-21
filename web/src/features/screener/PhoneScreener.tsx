import { useCallback, useMemo } from "react";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PhoneResultTable } from "./PhoneResultTable";
import { PhoneScreenerView, type PhoneScreenerViewProps } from "./PhoneScreenerView";
import { ScreenerPanel, type ScreenerSurface } from "./ScreenerPanel";
import type { ScreenerTableSlotProps } from "./ScreenerResults";

const renderPhoneScreenerView = (props: PhoneScreenerViewProps) => (
  <PhoneScreenerView {...props} />
);

const renderPhoneScreenerTable = (props: ScreenerTableSlotProps) => (
  <PhoneResultTable
    screen={props.screen}
    asOf={props.asOf}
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
  const screenerTab = usePhoneShellStore((s) => s.screenerTab);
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
      editingDraft: screenerTab !== "results",
      onOpenStock: openStock,
      renderTable: renderPhoneScreenerTable,
      renderPhoneView: renderPhoneScreenerView,
    }),
    [phoneSymbol, screenerTab, openStock],
  );
  if (!open) return null;
  return (
    <div className="fixed inset-x-0 bottom-[var(--safe-bottom)] top-[calc(var(--phone-bar-h)+var(--safe-top))] z-[var(--z-banner)] flex flex-col bg-bg pl-[var(--safe-left)] pr-[var(--safe-right)] phone-land:bottom-0 phone-land:left-[var(--safe-left)] phone-land:pb-[var(--safe-bottom)] phone-land:pl-0">
      <ScreenerPanel id={null} surface={surface} />
    </div>
  );
}
