import type { WindowId, WindowKind } from "../../layout/kinds";
import { isWindowLocked, useLayoutStore, type WindowState } from "../../stores/layout";

export const SYMBOL_ROW_COLLAPSE_KINDS: ReadonlySet<WindowKind> = new Set([
  "trades",
  "book",
  "program",
  "brokers",
  "premarket",
  "investors",
  "news",
]);

export function isSymbolRowCollapsed(window: WindowState | undefined, lockedWindows: readonly WindowId[]): boolean {
  return window !== undefined && SYMBOL_ROW_COLLAPSE_KINDS.has(window.kind) && window.link !== null && !isWindowLocked(window, lockedWindows);
}

export function useSymbolRowCollapsed(id: WindowId): boolean {
  return useLayoutStore((s) => isSymbolRowCollapsed(s.layout.windows.find((w) => w.id === id), s.lockedWindows));
}
