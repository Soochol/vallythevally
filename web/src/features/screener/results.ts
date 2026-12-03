import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";

export function nextResult(rows: readonly ScreenerRow[], from: SymbolCode | null, step: -1 | 1): SymbolCode | null {
  const at = rows.findIndex((row) => row.symbol === from);
  const next = at < 0 ? (step === 1 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step));
  return next === at ? null : rows[next]?.symbol ?? null;
}

type ResultKey = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented">;
export type ResultAction = { kind: "run" } | { kind: "move"; step: -1 | 1 };

export function resultKeyAction(event: ResultKey): ResultAction | null {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return null;
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) return { kind: "run" };
  if (event.ctrlKey || event.metaKey) return null;
  if (event.key === "ArrowDown") return { kind: "move", step: 1 };
  return event.key === "ArrowUp" ? { kind: "move", step: -1 } : null;
}

export interface ScrollAnchorInput {
  readonly prevScrollTop: number;
  readonly rowHeight: number;
  readonly prevRows: readonly ScreenerRow[];
  readonly nextRows: readonly ScreenerRow[];
  readonly maxScrollTop?: number;
}

const ANCHOR_FALLBACK_WINDOW = 10;

function clampScrollTop(value: number, maxScrollTop?: number): number {
  const floored = Math.max(0, value);
  return maxScrollTop === undefined ? floored : Math.min(floored, Math.max(0, maxScrollTop));
}

export function computeAnchoredScrollTop({
  prevScrollTop,
  rowHeight,
  prevRows,
  nextRows,
  maxScrollTop,
}: ScrollAnchorInput): number | null {
  if (prevScrollTop <= 0 || rowHeight <= 0 || prevRows.length === 0 || nextRows.length === 0) {
    return null;
  }

  const startIndex = Math.min(prevRows.length - 1, Math.floor(prevScrollTop / rowHeight));
  const endIndex = Math.min(prevRows.length, startIndex + ANCHOR_FALLBACK_WINDOW);
  const nextIndexBySymbol = new Map<SymbolCode, number>();
  for (let i = 0; i < nextRows.length; i += 1) {
    nextIndexBySymbol.set(nextRows[i]!.symbol, i);
  }

  for (let candidateIndex = startIndex; candidateIndex < endIndex; candidateIndex += 1) {
    const symbol = prevRows[candidateIndex]!.symbol;
    const nextIndex = nextIndexBySymbol.get(symbol);
    if (nextIndex === undefined) continue;
    if (candidateIndex === startIndex && nextIndex === startIndex) return null;
    const viewportOffset = candidateIndex * rowHeight - prevScrollTop;
    const target = clampScrollTop(nextIndex * rowHeight - viewportOffset, maxScrollTop);
    return target === prevScrollTop ? null : target;
  }

  return null;
}
