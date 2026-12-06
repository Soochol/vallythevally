const PHONE_DENSITY_MEDIA = "(width < 48rem), ((height < 30rem) and (pointer: coarse))";
const rootPxCache = new Map<string, number>();
let cachedDensityKey: string | null = null;
let phoneMediaQuery: MediaQueryList | null = null;

function getPhoneMediaQuery(): MediaQueryList | null {
  if (phoneMediaQuery !== null) return phoneMediaQuery;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  phoneMediaQuery = window.matchMedia(PHONE_DENSITY_MEDIA);
  return phoneMediaQuery;
}

function densityKey(): string {
  if (typeof document === "undefined") return "compact:0";
  const density = document.documentElement.dataset.density ?? "compact";
  const phone = getPhoneMediaQuery()?.matches ? "1" : "0";
  return `${density}:${phone}`;
}

export function resetDensityCssCache(): void {
  rootPxCache.clear();
  cachedDensityKey = null;
  if (!mediaBound) phoneMediaQuery = null;
}

export function readDensityCssPx(property: string, fallback: number): number {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return fallback;
  const key = densityKey();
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

const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;
let mediaBound = false;

function notifyDensityChange(): void {
  resetDensityCssCache();
  listeners.forEach((listener) => listener());
}

function ensureObserver(): void {
  if (observer === null && typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(notifyDensityChange);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-density"] });
  }
  if (!mediaBound) {
    const mq = getPhoneMediaQuery();
    if (mq !== null) {
      mq.addEventListener("change", notifyDensityChange);
      mediaBound = true;
    }
  }
}

function maybeDisconnectObserver(): void {
  if (listeners.size !== 0) return;
  if (observer !== null) {
    observer.disconnect();
    observer = null;
  }
  if (mediaBound && phoneMediaQuery !== null) {
    phoneMediaQuery.removeEventListener("change", notifyDensityChange);
    mediaBound = false;
  }
}

export function observeDensityAttr(listener: () => void): () => void {
  listeners.add(listener);
  ensureObserver();
  return () => {
    listeners.delete(listener);
    maybeDisconnectObserver();
  };
}
