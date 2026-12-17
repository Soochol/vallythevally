import { windowId, type WindowId } from "../layout/kinds";

type TouchListener = (id: WindowId) => void;
export type ListOwnerPreserver = (owner: WindowId, touched: WindowId) => boolean;

let lastClicked: WindowId | null = null;
let hasTouched = false;
let listOwner: WindowId | null = null;
const mountedListWindows = new Set<WindowId>();
const fallbackListWindows: WindowId[] = [];
const touchListeners = new Set<TouchListener>();
let keepListOwner: ListOwnerPreserver = () => false;

interface WindowHostElement {
  readonly dataset: Record<string, string | undefined>;
  closest(selector: string): WindowHostElement | null;
  querySelector(selector: string): WindowHostElement | null;
}

function isWindowHostElement(target: EventTarget | null): target is EventTarget & WindowHostElement {
  const elementCtor = (globalThis as { Element?: abstract new (...args: never[]) => unknown }).Element;
  return typeof elementCtor === "function" && target instanceof elementCtor;
}

export function windowIdFromTarget(target: EventTarget | null): WindowId | null {
  if (!isWindowHostElement(target)) return null;
  if (target.closest(".dock-tab-close") !== null) return null;
  const direct = target.closest("[data-window-id], [data-canvas-window], [data-dock-float]");
  const tabGroup = direct ? null : target.closest(".dock-tab-group");
  const host = direct
    ?? (tabGroup
      ? (tabGroup.dataset.selected !== undefined ? tabGroup.querySelector("[data-window-id]") : null)
      : target.closest("[data-dock-window]"));
  if (!host) return null;
  const id = host.dataset.windowId ?? host.dataset.canvasWindow ?? host.dataset.dockFloat ?? host.dataset.dockWindow;
  return id ? windowId(id) : null;
}

export function onWindowTouch(listener: TouchListener): () => void {
  touchListeners.add(listener);
  return () => {
    touchListeners.delete(listener);
  };
}

export function setListOwnerPreserver(preserver: ListOwnerPreserver) {
  keepListOwner = preserver;
}

export function touchWindow(id: WindowId) {
  const currentOwner = activeListWindow();
  lastClicked = id;
  hasTouched = true;
  if (mountedListWindows.has(id)) {
    listOwner = id;
  } else if (currentOwner !== null && keepListOwner(currentOwner, id)) {
    listOwner = currentOwner;
  } else {
    listOwner = null;
  }
  for (const listener of touchListeners) listener(id);
}

export function touchWindowFromTarget(target: EventTarget | null) {
  const id = windowIdFromTarget(target);
  if (id !== null) touchWindow(id);
}

export function activeWindowId(): WindowId | null {
  return lastClicked;
}

export function clearActiveWindow() {
  lastClicked = null;
  hasTouched = false;
  listOwner = null;
}

export function registerListWindow(id: WindowId, options?: { readonly fallback?: boolean }): () => void {
  mountedListWindows.add(id);
  if (options?.fallback && !fallbackListWindows.includes(id)) fallbackListWindows.push(id);
  if (lastClicked === id) listOwner = id;
  return () => {
    mountedListWindows.delete(id);
    const index = fallbackListWindows.indexOf(id);
    if (index >= 0) fallbackListWindows.splice(index, 1);
  };
}

export function activeListWindow(): WindowId | null {
  if (listOwner !== null) {
    if (!mountedListWindows.has(listOwner)) return null;
    if (lastClicked !== null && lastClicked !== listOwner && !keepListOwner(listOwner, lastClicked)) return null;
    return listOwner;
  }
  if (!hasTouched) {
    return fallbackListWindows.find((id) => mountedListWindows.has(id)) ?? null;
  }
  return null;
}

export function resetActiveWindow() {
  lastClicked = null;
  hasTouched = false;
  listOwner = null;
  mountedListWindows.clear();
  fallbackListWindows.length = 0;
}
