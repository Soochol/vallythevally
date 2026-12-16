import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { useTickReplayStore } from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { matchesTickReplayWindow } from "../tick-replay/scope";

let bookReplayAccessDenied = false;

export function noteBookReplayAccessDenied(denied: boolean): void {
  bookReplayAccessDenied = denied;
}

export function isOrderLockedNow(code: SymbolCode, windowId: WindowId): boolean {
  const tick = useTickReplayStore.getState().state;
  if (tick.kind === "active" && matchesTickReplayWindow(useLayoutStore.getState().layout, windowId, code, tick.target)) return true;
  return useUiStore.getState().prefs.bookReplay && !bookReplayAccessDenied;
}
