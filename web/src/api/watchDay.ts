import type { SymbolCode } from "./generated/SymbolCode";
import type { Venue } from "./generated/Venue";
import type { WatchDayPage } from "./generated/WatchDayPage";
import { getJson } from "./http";

export const WATCH_DAY_CHUNK = 200;

export function fetchWatchDay(symbols: readonly SymbolCode[], venue: Venue, signal?: AbortSignal): Promise<WatchDayPage> {
  return getJson<WatchDayPage>(`/api/watch/day?${new URLSearchParams({ symbols: symbols.join(","), venue })}`, signal);
}
