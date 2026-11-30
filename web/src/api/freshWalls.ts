import { getJson } from "./http";
import type { FreshWallsPage } from "./generated/FreshWallsPage";
import type { SymbolCode } from "./generated/SymbolCode";

export function fetchFreshWalls(symbol: SymbolCode, date: string, windowMin: number, signal?: AbortSignal): Promise<FreshWallsPage> {
  const params = new URLSearchParams({ date, window: String(windowMin) });
  return getJson<FreshWallsPage>(`/api/symbols/${encodeURIComponent(symbol)}/fresh-walls?${params}`, signal);
}
