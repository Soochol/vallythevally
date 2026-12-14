import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { releaseOrderAccountHold } from "../order/orderAccountHold";
import { addWindow, workspaceRoom } from "../workspace/manage";

export function openOrderFor(code: SymbolCode, accountRef: string): void {
  releaseOrderAccountHold();
  const ui = useUiStore.getState();
  if (ui.prefs.orderSettings.account !== accountRef) ui.setOrderSettings({ ...ui.prefs.orderSettings, account: accountRef });
  const existing = useLayoutStore.getState().layout.windows.find((window) => window.kind === "order")?.id ?? addWindow("order", workspaceRoom());
  if (existing !== null) useLayoutStore.getState().setWindowSymbol(existing, { code }, { unlock: true });
}
