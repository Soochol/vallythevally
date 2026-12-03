import type { WindowId } from "../../layout/kinds";
import { windowName, type WindowState } from "../../stores/layout";

export function windowTabLabel(windows: readonly WindowState[], id: WindowId): string {
  const win = windows.find((item) => item.id === id);
  if (!win) return "";
  return windowName(windows, win);
}
