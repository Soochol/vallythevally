import { useSyncExternalStore } from "react";

let cachedByDoc = new WeakMap<Document, number>();
let watchedMedia: MediaQueryList | null = null;
const listeners = new Set<() => void>();

const invalidateCache = () => {
  cachedByDoc = new WeakMap<Document, number>();
  for (const listener of listeners) listener();
};

function watchPointerCoarse(): void {
  if (watchedMedia !== null || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  const media = window.matchMedia("(pointer: coarse)");
  if (typeof media.addEventListener !== "function") return;
  watchedMedia = media;
  media.addEventListener("change", invalidateCache);
}

export function measureScrollbarWidth(doc?: Document): number {
  const target = doc ?? (typeof document === "undefined" ? undefined : document);
  if (!target || typeof target.createElement !== "function" || !target.body) return 0;
  const probe = target.createElement("div");
  probe.style.cssText = "position:fixed;top:-200px;left:-200px;width:100px;height:100px;overflow-y:auto;overflow-x:hidden;scrollbar-gutter:stable;visibility:hidden;pointer-events:none;";
  target.body.appendChild(probe);
  try {
    return Math.max(0, probe.offsetWidth - probe.clientWidth);
  } finally {
    probe.remove();
  }
}

export function browserScrollbarWidth(): number {
  if (typeof document === "undefined" || !document.body || typeof document.createElement !== "function") return 0;
  watchPointerCoarse();
  const cached = cachedByDoc.get(document);
  if (cached !== undefined) return cached;
  const measured = measureScrollbarWidth(document);
  cachedByDoc.set(document, measured);
  return measured;
}

export function subscribeScrollbarWidth(listener: () => void): () => void {
  watchPointerCoarse();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useScrollbarWidth = (): number =>
  useSyncExternalStore(subscribeScrollbarWidth, browserScrollbarWidth, () => 0);

export function resetScrollbarWidthCache(): void {
  cachedByDoc = new WeakMap<Document, number>();
  if (watchedMedia !== null && typeof watchedMedia.removeEventListener === "function") {
    watchedMedia.removeEventListener("change", invalidateCache);
  }
  watchedMedia = null;
  listeners.clear();
}
