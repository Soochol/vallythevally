import { seriesKeyId, type SeriesKey } from "../api/bars";
import type { StreamRef } from "./protocol";

const holds = new Map<object, readonly SeriesKey[]>();
const watchers = new Set<() => void>();

const heldKeys = (): SeriesKey[] => [...holds.values()].flat();

export function keepSeriesLive(holder: object, keys: readonly SeriesKey[]): void {
  const before = (holds.get(holder) ?? []).map(seriesKeyId).join();
  if (before === keys.map(seriesKeyId).join()) return;
  if (keys.length === 0) holds.delete(holder);
  else holds.set(holder, keys);
  for (const watcher of [...watchers]) watcher();
}

export const seriesKeptLive = (key: SeriesKey): boolean => heldKeys().some((held) => seriesKeyId(held) === seriesKeyId(key));

export const streamKeptLive = ({ channel, symbol }: StreamRef): boolean => channel === "index" && heldKeys().some((held) => held.symbol === symbol);

export function watchKeptLive(watcher: () => void): void {
  watchers.add(watcher);
}
