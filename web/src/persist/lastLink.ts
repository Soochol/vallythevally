import type { LinkColor } from "../api/generated/LinkColor";
import { LINK_COLORS } from "../api/linkColors";

export const LAST_LINK_STORAGE_KEY = "vally.lastUsedLink";

interface LastLinkStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const isLinkColor = (value: unknown): value is LinkColor =>
  typeof value === "string" && (LINK_COLORS as readonly string[]).includes(value);

const browserStorage = (): LastLinkStorage | null => {
  try {
    return (globalThis as { localStorage?: LastLinkStorage }).localStorage ?? null;
  } catch {
    return null;
  }
};

export function readLastLink(storage: () => LastLinkStorage | null = browserStorage): LinkColor | null {
  try {
    const raw = storage()?.getItem(LAST_LINK_STORAGE_KEY) ?? null;
    return isLinkColor(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeLastLink(link: LinkColor, storage: () => LastLinkStorage | null = browserStorage): void {
  try {
    storage()?.setItem(LAST_LINK_STORAGE_KEY, link);
  } catch {
    return;
  }
}

export function clearLastLink(storage: () => LastLinkStorage | null = browserStorage): void {
  try {
    storage()?.removeItem?.(LAST_LINK_STORAGE_KEY);
  } catch {
    return;
  }
}
