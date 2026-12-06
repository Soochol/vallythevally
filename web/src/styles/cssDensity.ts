import { appliedDensity, subscribeDensity } from "../persist/density";

const rootPxCache = new Map<string, number>();
let cachedDensityKey: string | null = null;
let subscribed = false;

export function resetDensityCssCache(): void {
  rootPxCache.clear();
  cachedDensityKey = null;
}

function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;
  subscribeDensity(resetDensityCssCache);
}

export function readDensityCssPx(property: string, fallback: number): number {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return fallback;
  ensureSubscribed();
  const key = appliedDensity();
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
