import { windowId } from "../../layout/kinds";
import type { StripView } from "./tabStrip";

export const TAB_SCROLL_SELECTOR = "[data-tab-scroll]";

export function stripUnder(root: HTMLElement, point: { x: number; y: number }): { group: string; scroller: HTMLElement } | null {
  for (const strip of root.querySelectorAll<HTMLElement>("[data-dock-group] > .dock-tabs")) {
    const box = strip.getBoundingClientRect();
    if (point.x < box.left || point.x >= box.right || point.y < box.top || point.y >= box.bottom) continue;
    const group = strip.parentElement?.dataset.dockGroup;
    const scroller = strip.querySelector<HTMLElement>(TAB_SCROLL_SELECTOR);
    return group && scroller ? { group, scroller } : null;
  }
  return null;
}

export function readStripView(scroller: HTMLElement): StripView {
  const tabs = Array.from(scroller.querySelectorAll<HTMLElement>("[data-tab-window]"), (tab) => ({ window: windowId(tab.dataset.tabWindow!), left: tab.offsetLeft, width: tab.offsetWidth }));
  return { tabs, gap: parseFloat(getComputedStyle(scroller).columnGap) || 0, scrollLeft: scroller.scrollLeft, viewWidth: scroller.clientWidth };
}

export const contentX = (scroller: HTMLElement, clientX: number) => clientX - scroller.getBoundingClientRect().left + scroller.scrollLeft;
