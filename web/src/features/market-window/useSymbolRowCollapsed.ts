import { kindSpec, type WindowId } from "../../layout/kinds";
import { isWindowLocked, useLayoutStore, type WindowState } from "../../stores/layout";

export function isSymbolRowCollapsed(window: WindowState | undefined, lockedWindows: readonly WindowId[]): boolean {
  return window !== undefined && kindSpec(window.kind).collapsesSymbolRow === true && window.link !== null && !isWindowLocked(window, lockedWindows);
}

export function useSymbolRowCollapsed(id: WindowId): boolean {
  return useLayoutStore((s) => isSymbolRowCollapsed(s.layout.windows.find((w) => w.id === id), s.lockedWindows));
}
