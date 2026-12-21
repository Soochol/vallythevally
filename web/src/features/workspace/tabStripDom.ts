import { windowId } from "../../layout/kinds";
import type { StripView } from "./tabStrip";

export const TAB_SCROLL_SELECTOR = "[data-tab-scroll]";

export type StripHost = { kind: "group"; id: string } | { kind: "float"; id: string };
export type DockHit =
  | { kind: "strip"; host: StripHost; scroller: HTMLElement }
  | { kind: "float-cover" };

export function dockHitAt(root: HTMLElement, point: { x: number; y: number }, ignoreFloatId?: string | null): DockHit | null {
  for (const element of document.elementsFromPoint(point.x, point.y)) {
    if (element.closest(".window-resize")) continue;
    const frame = element.closest<HTMLElement>("[data-dock-group], [data-dock-float-id]");
    if (!frame || !root.contains(frame)) continue;
    if (frame.dataset.dockFloatId !== undefined) {
      if (ignoreFloatId && frame.dataset.dockFloatId === ignoreFloatId) continue;
      const strip = element.closest<HTMLElement>(".window-head");
      const scroller = strip && frame.contains(strip) ? strip.querySelector<HTMLElement>(TAB_SCROLL_SELECTOR) : null;
      return scroller ? { kind: "strip", host: { kind: "float", id: frame.dataset.dockFloatId }, scroller } : { kind: "float-cover" };
    }
    if (frame.dataset.dockGroup !== undefined) {
      const strip = element.closest<HTMLElement>(".dock-tabs");
      if (!strip || !frame.contains(strip)) return null;
      const scroller = strip.querySelector<HTMLElement>(TAB_SCROLL_SELECTOR);
      return scroller ? { kind: "strip", host: { kind: "group", id: frame.dataset.dockGroup }, scroller } : null;
    }
  }
  return null;
}

export function hostSelector(host: StripHost): string {
  const id = CSS.escape(host.id);
  return host.kind === "group" ? `[data-dock-group="${id}"]` : `[data-dock-float-id="${id}"]`;
}

export function scrollerForHost(root: HTMLElement, host: StripHost): HTMLElement | null {
  return root.querySelector<HTMLElement>(`${hostSelector(host)} ${TAB_SCROLL_SELECTOR}`);
}

export function readStripView(scroller: HTMLElement): StripView {
  const tabs = Array.from(scroller.querySelectorAll<HTMLElement>("[data-tab-window]"), (tab) => ({ window: windowId(tab.dataset.tabWindow!), left: tab.offsetLeft, width: tab.offsetWidth }));
  return { tabs, gap: parseFloat(getComputedStyle(scroller).columnGap) || 0, scrollLeft: scroller.scrollLeft, viewWidth: scroller.clientWidth };
}

export const contentX = (scroller: HTMLElement, clientX: number) => clientX - scroller.getBoundingClientRect().left + scroller.scrollLeft;
