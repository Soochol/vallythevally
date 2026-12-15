import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useTapeGrid } from "./tapeGridActions";
import { heldCellsLabel } from "./tapeCellSearch";

export function TapeHeldCells({ windowId, code }: { windowId: WindowId; code: SymbolCode }) {
  const label = heldCellsLabel(useTapeGrid(windowId), code);
  return label === null ? null : (
    <span data-testid="tape-search-held" className="flex-none whitespace-nowrap text-xs text-text-2">
      {label}
    </span>
  );
}
