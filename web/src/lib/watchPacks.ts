import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Watchlist } from "../api/generated/Watchlist";
import { createGroupWithSymbols, DEFAULT_WATCH_GROUP_NAME, editMemo, putSymbols } from "./watchlist";

export type WatchPackId = "cap" | "semi" | "battery" | "defense" | "bio" | "internet";

export interface SymbolPack {
  readonly name: string;
  readonly codes: readonly SymbolCode[];
}

export interface WatchPack extends SymbolPack {
  readonly id: WatchPackId;
}

export const DEFAULT_WATCH_PACK: WatchPack = Object.freeze({
  id: "cap",
  name: "시총 대표",
  codes: Object.freeze([
    "005930",
    "000660",
    "402340",
    "373220",
    "009150",
    "207940",
    "005380",
    "032830",
    "028260",
    "105560",
  ]),
});

export const THEME_WATCH_PACKS: readonly WatchPack[] = Object.freeze([
  Object.freeze({
    id: "semi",
    name: "반도체",
    codes: Object.freeze(["005930", "000660", "042700", "000990", "058470", "240810"]),
  }),
  Object.freeze({
    id: "battery",
    name: "2차전지",
    codes: Object.freeze(["373220", "006400", "247540", "086520", "003670", "066970"]),
  }),
  Object.freeze({
    id: "defense",
    name: "방산·조선",
    codes: Object.freeze(["012450", "079550", "047810", "064350", "329180", "042660", "010140"]),
  }),
  Object.freeze({
    id: "bio",
    name: "바이오",
    codes: Object.freeze(["207940", "068270", "196170", "000100", "028300"]),
  }),
  Object.freeze({
    id: "internet",
    name: "인터넷·게임",
    codes: Object.freeze(["035420", "035720", "259960", "036570"]),
  }),
]);

export const WATCH_PACKS: readonly WatchPack[] = Object.freeze([DEFAULT_WATCH_PACK, ...THEME_WATCH_PACKS]);
export interface WatchPackResult {
  readonly list: Watchlist;
  readonly added: number;
  readonly blocked: number;
}

export function addWatchPackResult(
  list: Watchlist,
  pack: SymbolPack,
  groupId: string,
  symbolCap: number | null = null,
  usedSymbols?: ReadonlySet<SymbolCode>,
): WatchPackResult {
  const existing = list.groups.find((group) => group.name === pack.name);
  if (existing) return putSymbols(list, pack.codes, existing.id, symbolCap, usedSymbols);
  if (list.groups.length === 1 && list.groups[0]!.symbols.length === 0) {
    const only = list.groups[0]!;
    const renamed = editMemo(list, only.id, { name: pack.name, icon: only.icon, color: only.color });
    const result = putSymbols(renamed, pack.codes, only.id, symbolCap, usedSymbols);
    if (result.added === 0 && result.blocked > 0) return { list, added: 0, blocked: result.blocked };
    return result;
  }
  const result = createGroupWithSymbols(list, groupId, pack.name, pack.codes, symbolCap, usedSymbols);
  return { list: result.list, added: result.added, blocked: result.blocked };
}

const packGroupOf = (list: Watchlist, pack: SymbolPack) =>
  list.groups.find((group) => group.name === pack.name && group.symbols.some((code) => pack.codes.includes(code)));

export function missingFromPack(list: Watchlist, pack: SymbolPack): number | null {
  const group = packGroupOf(list, pack);
  return group === undefined ? null : pack.codes.filter((code) => !group.symbols.includes(code)).length;
}

export function removeWatchPack(list: Watchlist, pack: SymbolPack): Watchlist {
  const group = packGroupOf(list, pack);
  if (group === undefined) return list;
  const kept = group.symbols.filter((code) => !pack.codes.includes(code));
  const groups = list.groups.flatMap((other) => {
    if (other !== group) return [other];
    if (kept.length > 0) return [{ ...group, symbols: kept }];
    return list.groups.length > 1 ? [] : [{ id: group.id, name: DEFAULT_WATCH_GROUP_NAME, symbols: [] }];
  });
  const stillHeld = new Set(groups.flatMap((other) => other.symbols));
  return { ...list, symbols: list.symbols.filter((code) => stillHeld.has(code) || !group.symbols.includes(code)), groups };
}

export function addWatchPack(
  list: Watchlist,
  pack: SymbolPack,
  groupId: string,
  symbolCap: number | null = null,
  usedSymbols?: ReadonlySet<SymbolCode>,
): Watchlist {
  return addWatchPackResult(list, pack, groupId, symbolCap, usedSymbols).list;
}
