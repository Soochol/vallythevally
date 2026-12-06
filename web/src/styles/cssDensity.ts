import { PHONE_QUERY } from "../lib/media";
import { appliedDensity, subscribeDensity } from "../persist/density";

const rootPxCache = new Map<string, number>();
let cachedDensityKey: string | null = null;
let subscribed = false;
let phoneMedia: MediaQueryList | null = null;
let boundMatchMedia: typeof window.matchMedia | null = null;

function clearCache(): void {
  rootPxCache.clear();
  cachedDensityKey = null;
}

export function resetDensityCssCache(): void {
  clearCache();
  phoneMedia?.removeEventListener?.("change", clearCache);
  phoneMedia = null;
  boundMatchMedia = null;
}

function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;
  subscribeDensity(clearCache);
}

function isPhoneDensityMedia(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  if (phoneMedia === null || boundMatchMedia !== window.matchMedia) {
    phoneMedia?.removeEventListener?.("change", clearCache);
    boundMatchMedia = window.matchMedia;
    phoneMedia = window.matchMedia(PHONE_QUERY);
    phoneMedia.addEventListener?.("change", clearCache);
  }
  return phoneMedia.matches;
}

export function readDensityCssPx(property: string, fallback: number): number {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return fallback;
  ensureSubscribed();
  const key = `${appliedDensity()}:${isPhoneDensityMedia() ? "phone" : "desktop"}`;
  if (cachedDensityKey !== key) {
    rootPxCache.clear();
    cachedDensityKey = key;
  }
  const hit = rootPxCache.get(property);
  if (hit !== undefined) return hit;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(property).trim();
  const parsed = Number.parseFloat(raw);
  const value = Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  rootPxCache.set(property, value);
  return value;
}
