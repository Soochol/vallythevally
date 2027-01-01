import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { linkedWindowSymbol, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";

export function useLinkedStock(id: WindowId): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => {
    const symbol = linkedWindowSymbol(s.layout, id, activeCell, s.groupSymbols);
    return symbol === null || isIndexCode(symbol) ? null : symbol;
  });
}
