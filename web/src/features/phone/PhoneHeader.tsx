import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { CellStatus } from "../../chart/ChartController";
import { direction, formatChange, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode, symbolSub } from "../../lib/symbol";
import { usePublicMode } from "../../public-mode/serverMode";
import type { ChartWindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { Attribution } from "../status/attribution";
import { ConnectionIndicator, useConnectionView } from "../status/ConnectionIndicator";
import { VenuePicker } from "../venue/VenuePicker";
import { ChartJumpChip } from "../workspace/ChartJumpChip";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;

export function PhoneHeader({ cell, info, status }: { cell: ChartWindowState; info: SymbolInfo | undefined; status: CellStatus }) {
  const openSearch = useSelectionStore((s) => s.openSearch);
  const isIndex = isIndexCode(cell.symbol);
  const connection = useConnectionView();
  const publicMode = usePublicMode();
  const ready = status.kind === "ready" ? status : null;
  const chg = ready?.prev ? ready.latest.c - ready.prev.c : 0;
  const dir = DIR_CLASS[direction(chg)];

  return (
    <header className="hidden px-3 pb-1 pt-2 [grid-area:mhead] phone:block phone-land:flex phone-land:h-[var(--phone-head-h)] phone-land:items-center phone-land:border-b phone-land:border-line phone-land:px-2 phone-land:py-0">
      <div className="min-w-0 phone-land:flex phone-land:items-center phone-land:gap-2">
        <div className="flex items-center gap-2 phone-land:min-w-0">
          <button type="button" className="flex min-h-11 min-w-0 flex-1 items-baseline gap-1 overflow-hidden py-2 text-left phone-land:max-w-[160px] phone-land:flex-none phone-land:items-center phone-land:py-0" aria-haspopup="dialog" onClick={() => openSearch()}>
            <b className="min-w-0 truncate text-l font-[600]">{info?.name ?? cell.symbol}</b>
            <small className="flex-none text-s text-text-3 phone-land:hidden">{symbolSub(cell.symbol, info)}</small>
          </button>
        </div>
        <div className="flex min-h-11 items-center gap-2 phone-land:h-auto phone-land:min-h-0 phone-land:flex-none">
          <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden phone-land:flex-none">
          {ready ? (
            <>
              <strong className={`text-h font-[600] tracking-[-0.02em] ${dir}`}>{formatPrice(ready.latest.c, isIndex)}</strong>
              {ready.prev && (
                <span className={`whitespace-pre ${dir} phone-land:text-b`}>
                  <span className="phone-land:hidden">{formatChange(chg, isIndex)} </span>
                  {formatPercent((chg / ready.prev.c) * 100)}
                </span>
              )}
            </>
          ) : (
            <strong className="text-h font-[600] text-text-3">—</strong>
          )}
          </div>
          <div className="flex flex-none items-center gap-2 phone-land:hidden">
            <ChartJumpChip cellId={cell.id} variant="phone" />
            <VenuePicker variant="phone" />
          </div>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-text-2 phone-land:hidden">
          {!publicMode && <ConnectionIndicator view={connection} />}
          <Attribution text="Lightweight Charts™" className="text-text-3 underline underline-offset-2" />
        </div>
      </div>
    </header>
  );
}
