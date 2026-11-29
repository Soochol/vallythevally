import type { QueryClient } from "@tanstack/react-query";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { WindowId } from "../../layout/kinds";
import { PERIOD_LABEL } from "../../lib/symbol";
import { windowName, type WindowState } from "../../stores/layout";

export type SymbolNameLookup = (code: SymbolCode) => string | undefined;

export function lookupCachedSymbolName(queryClient: Pick<QueryClient, "getQueryData">): SymbolNameLookup {
  return (code) => queryClient.getQueryData<SymbolInfo>(["symbol", code])?.name;
}

export function windowTabLabel(
  windows: readonly WindowState[],
  id: WindowId,
  symbolName: SymbolNameLookup = () => undefined,
): string {
  const win = windows.find((item) => item.id === id);
  if (!win) return "";
  if (win.kind === "chart") {
    return `${symbolName(win.symbol) ?? win.symbol} ${PERIOD_LABEL[win.period]}`;
  }
  return windowName(windows, win);
}
