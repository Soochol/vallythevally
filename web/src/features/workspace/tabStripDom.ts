import { windowId } from "../../layout/kinds";
import type { StripView } from "./tabStrip";

export const TAB_SCROLL_SELECTOR = "[data-tab-scroll]";

export type StripHost = { kind: "group"; id: string } | { kind: "float"; id: string };
export type StripHit = { host: StripHost; scroller: HTMLElement };

export function stripUnder(root: HTMLElement, point: { x: number; y: number }, ignoreFloatId?: string | null): StripHit | null {
  for (const element of document.elementsFromPoint(point.x, point.y)) {
    if (element.closest(".window-resize")) continue;
    const frame = element.closest<HTMLElement>("[data-dock-group], [data-dock-float-id]");
    if (!frame || !root.contains(frame)) continue;
    if (frame.dataset.dockFloatId !== undefined) {
      if (ignoreFloatId && frame.dataset.dockFloatId === ignoreFloatId) continue;
      const strip = element.closest<HTMLElement>(".window-head");
      if (!strip || !frame.contains(strip)) return null;
      const scroller = strip.querySelector<HTMLElement>(TAB_SCROLL_SELECTOR);
      return scroller ? { host: { kind: "float", id: frame.dataset.dockFloatId }, scroller } : null;
    }
    if (frame.dataset.dockGroup !== undefined) {
      const strip = element.closest<HTMLElement>(".dock-tabs");
      if (!strip || !frame.contains(strip)) return null;
      const scroller = strip.querySelector<HTMLElement>(TAB_SCROLL_SELECTOR);
      return scroller ? { host: { kind: "group", id: frame.dataset.dockGroup }, scroller } : null;
    }
  }
  return null;
}

export function isCoveredByFloat(root: HTMLElement, point: { x: number; y: number }, ignoreFloatId?: string | null): boolean {
  for (const element of document.elementsFromPoint(point.x, point.y)) {
    if (element.closest(".window-resize")) continue;
    const frame = element.closest<HTMLElement>("[data-dock-group], [data-dock-float-id]");
    if (!frame || !root.contains(frame)) continue;
    if (frame.dataset.dockFloatId !== undefined) {
      if (ignoreFloatId && frame.dataset.dockFloatId === ignoreFloatId) continue;
      return true;
    }
    if (frame.dataset.dockGroup !== undefined) return false;
  }
  return false;
}

export function scrollerForHost(root: HTMLElement, host: StripHost): HTMLElement | null {
  const selector = host.kind === "group"
    ? `[data-dock-group="${host.id}"] ${TAB_SCROLL_SELECTOR}`
    : `[data-dock-float-id="${host.id}"] ${TAB_SCROLL_SELECTOR}`;
  return root.querySelector<HTMLElement>(selector);
}

export function readStripView(scroller: HTMLElement): StripView {
  const tabs = Array.from(scroller.querySelectorAll<HTMLElement>("[data-tab-window]"), (tab) => ({ window: windowId(tab.dataset.tabWindow!), left: tab.offsetLeft, width: tab.offsetWidth }));
  return { tabs, gap: parseFloat(getComputedStyle(scroller).columnGap) || 0, scrollLeft: scroller.scrollLeft, viewWidth: scroller.clientWidth };
}

export const contentX = (scroller: HTMLElement, clientX: number) => clientX - scroller.getBoundingClientRect().left + scroller.scrollLeft;
