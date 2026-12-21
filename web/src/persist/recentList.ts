import { useSyncExternalStore } from "react";

export interface RecentListStore<T extends string> {
  read(): T[];
  remember(item: T): void;
  useRecent(): readonly T[];
}

export function createRecentListStore<T extends string>(
  key: string,
  max: number,
  normalize: (item: unknown) => T | null,
): RecentListStore<T> {
  const empty: readonly T[] = [];
  const listeners = new Set<() => void>();
  let cachedRaw: string | null | undefined;
  let cachedList: readonly T[] = empty;

  const read = (): T[] => {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const out: T[] = [];
      const seen = new Set<T>();
      for (const item of parsed) {
        const normalized = normalize(item);
        if (normalized === null || seen.has(normalized)) continue;
        seen.add(normalized);
        out.push(normalized);
        if (out.length >= max) break;
      }
      return out;
    } catch {
      return [];
    }
  };

  const remember = (item: T): void => {
    const normalized = normalize(item);
    if (normalized === null) return;
    try {
      const next = [normalized, ...read().filter((entry) => entry !== normalized)].slice(0, max);
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
    cachedRaw = undefined;
    for (const listener of listeners) listener();
  };

  const snapshot = (): readonly T[] => {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      raw = null;
    }
    if (raw === cachedRaw) return cachedList;
    cachedRaw = raw;
    cachedList = read();
    return cachedList;
  };

  const subscribe = (listener: () => void): () => void => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const useRecent = (): readonly T[] => useSyncExternalStore(subscribe, snapshot, () => empty);

  return { read, remember, useRecent };
}
