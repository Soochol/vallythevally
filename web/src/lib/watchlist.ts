import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WatchGroup } from "../api/generated/WatchGroup";
import type { Watchlist } from "../api/generated/Watchlist";
import type { WatchView } from "../api/generated/WatchView";
import {
  DEFAULT_WATCH_GRID,
  normalizeWatchGrid,
  placeWatchGroups,
  sameWatchGrid,
  watchCellCount,
  watchGridFromView,
  type WatchGrid,
} from "../layout/windows/watchGrid";

export const WATCHLISTS_VERSION = 3;
export const MAX_WATCHLISTS = 20;
export const REMAINDER_WATCHLIST_NAME = "나머지";
export const DEFAULT_WATCHLIST_PREFIX = "목록 ";
export const MAX_WATCHLIST_NAME = 20;
export const MAX_WATCH_MEMO = 40;
export const MAX_WATCH_GROUPS = 100;
export const FIRST_WATCHLIST_ID = "01900000-0000-7000-8000-000000000002";
export const FIRST_WATCH_GROUP_ID = "01900000-0000-7000-8000-000000000003";
export const WATCHLIST_TITLE = "관심종목";
export const DEFAULT_WATCH_GROUP_NAME = "";
export const LOOSE_WATCH_GROUP_NAME = "기타";
export const DEFAULT_WATCHLISTS: readonly Watchlist[] = [
  {
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: [],
    groups: [{ id: FIRST_WATCH_GROUP_ID, name: DEFAULT_WATCH_GROUP_NAME, symbols: [] }],
  },
];

export const WATCH_COLUMNS = ["price", "change", "changeRate", "tradedValue", "volume", "program", "whale"] as const;
export type WatchColumn = (typeof WATCH_COLUMNS)[number];
export const DEFAULT_WATCH_COLUMNS: readonly WatchColumn[] = ["price", "changeRate"];
export const WATCH_COLUMN_LABEL: Record<WatchColumn, string> = {
  price: "현재가",
  change: "등락",
  changeRate: "등락률",
  tradedValue: "거래대금",
  volume: "거래량",
  program: "프로그램",
  whale: "고래",
};

export const WATCH_EXTRA_COLUMNS = ["program", "whale"] as const satisfies readonly WatchColumn[];
export type WatchExtraColumn = (typeof WATCH_EXTRA_COLUMNS)[number];
export const isMicroWatchColumn = (column: WatchColumn): boolean => (WATCH_EXTRA_COLUMNS as readonly WatchColumn[]).includes(column);
export const watchExtraColumns = (columns: readonly WatchColumn[]): readonly WatchExtraColumn[] => WATCH_EXTRA_COLUMNS.filter((column) => columns.includes(column));

export function addSymbol(list: readonly SymbolCode[], code: SymbolCode): readonly SymbolCode[] {
  return list.includes(code) ? list : [...list, code];
}

export function addSymbols(list: readonly SymbolCode[], codes: readonly SymbolCode[]): readonly SymbolCode[] {
  const have = new Set(list);
  const fresh = [...new Set(codes)].filter((c) => !have.has(c));
  return fresh.length === 0 ? list : [...list, ...fresh];
}

export interface WatchRowRef {
  code: SymbolCode;
  groupId: string;
}

export const rowKey = (row: WatchRowRef): string => JSON.stringify([row.groupId, row.code]);

export function rowExists(list: Watchlist, row: WatchRowRef): boolean {
  return list.groups.some((g) => g.id === row.groupId && g.symbols.includes(row.code));
}

function looseSymbols(list: Watchlist): readonly SymbolCode[] {
  const grouped = new Set(list.groups.flatMap((g) => g.symbols));
  return grouped.size === 0 ? list.symbols : list.symbols.filter((c) => !grouped.has(c));
}

export interface WatchSection {
  group: WatchGroup;
  symbols: readonly SymbolCode[];
}

export function watchSections(list: Watchlist): readonly WatchSection[] {
  return list.groups.map((group) => ({ group, symbols: group.symbols }));
}

export const displayOrder = (list: Watchlist): readonly SymbolCode[] => {
  const groupedOrder = list.groups.flatMap((g) => g.symbols);
  const loose = looseSymbols(list);
  return loose.length === 0 ? groupedOrder : [...groupedOrder, ...loose];
};

export const isBlankMemo = (group: Pick<WatchGroup, "name" | "icon">): boolean => group.name === "" && group.icon === undefined;

export function watchGroupLabel(group: WatchGroup, nameOf: (code: SymbolCode) => string): string {
  if (group.name !== "") return group.name;
  const first = group.symbols[0];
  if (first === undefined) return "빈칸";
  return group.symbols.length === 1 ? nameOf(first) : `${nameOf(first)} 외 ${group.symbols.length - 1}종목`;
}

const sameCodes = (a: readonly SymbolCode[], b: readonly SymbolCode[]) => a.length === b.length && a.every((c, i) => c === b[i]);

export function sameWatchlist(a: Watchlist, b: Watchlist): boolean {
  return a.id === b.id && a.name === b.name && sameCodes(a.symbols, b.symbols) && a.groups.length === b.groups.length &&
    a.groups.every((g, i) => g.id === b.groups[i]!.id && g.name === b.groups[i]!.name && g.icon === b.groups[i]!.icon && sameCodes(g.symbols, b.groups[i]!.symbols));
}

export function sameWatchlists(a: readonly Watchlist[], b: readonly Watchlist[]): boolean {
  return a.length === b.length && a.every((list, index) => sameWatchlist(list, b[index]!));
}

export function allWatchlistSymbols(lists: readonly Watchlist[]): Set<SymbolCode> {
  return new Set(lists.flatMap((list) => list.symbols));
}

const withGroups = (list: Watchlist, f: (groups: readonly WatchGroup[]) => readonly WatchGroup[]): Watchlist => {
  const groups = f(list.groups);
  return groups === list.groups ? list : { ...list, groups: [...groups] };
};

const withoutCode = (groups: readonly WatchGroup[], code: SymbolCode): readonly WatchGroup[] =>
  groups.some((g) => g.symbols.includes(code)) ? groups.map((g) => g.symbols.includes(code) ? { ...g, symbols: g.symbols.filter((c) => c !== code) } : g) : groups;

export type PutOutcome = "added" | "joined" | "already" | "missing" | "limit";

function insertBefore(codes: readonly SymbolCode[], code: SymbolCode, before: SymbolCode | null): SymbolCode[] {
  const at = before === null ? -1 : codes.indexOf(before);
  return at < 0 ? [...codes, code] : [...codes.slice(0, at), code, ...codes.slice(at)];
}

export function defaultPutGroup(list: Watchlist, remembered: string | null = null): string | null {
  if (remembered !== null && list.groups.some((g) => g.id === remembered)) return remembered;
  return list.groups[0]?.id ?? null;
}

const MAX_WATCHLIST_ID_BYTES = 64;
const utf8 = new TextEncoder();

function clipToBytes(text: string, limit: number): string {
  let used = 0;
  let clipped = "";
  for (const char of text) {
    used += utf8.encode(char).length;
    if (used > limit) break;
    clipped += char;
  }
  return clipped;
}

export type LooseGroupId = (list: Watchlist, taken?: ReadonlySet<string>) => string;

export function looseGroupIdOf(list: Watchlist, otherTaken: ReadonlySet<string> = new Set()): string {
  const taken = new Set([...otherTaken, ...list.groups.map((g) => g.id)]);
  const candidate = (suffix: string) => `${clipToBytes(list.id, MAX_WATCHLIST_ID_BYTES - utf8.encode(suffix).length)}${suffix}`;
  let id = candidate(":loose");
  for (let n = 2; taken.has(id); n += 1) id = candidate(`:loose-${n}`);
  return id;
}

export function groupLooseSymbols(list: Watchlist, newId: LooseGroupId = looseGroupIdOf, taken?: ReadonlySet<string>): Watchlist {
  if (list.groups.length === 0) {
    return {
      ...list,
      groups: [{ id: newId(list, taken), name: DEFAULT_WATCH_GROUP_NAME, symbols: [...list.symbols] }],
    };
  }
  const loose = looseSymbols(list);
  if (loose.length === 0) return list;
  if (list.groups.length >= MAX_WATCH_GROUPS) {
    const lastIndex = list.groups.length - 1;
    return {
      ...list,
      groups: list.groups.map((g, i) => (i === lastIndex ? { ...g, symbols: [...g.symbols, ...loose] } : g)),
    };
  }
  const name = listNameFrom(list.groups, LOOSE_WATCH_GROUP_NAME);
  return {
    ...list,
    groups: [...list.groups, { id: newId(list, taken), name, symbols: [...loose] }],
  };
}

export interface WatchlistNormalizationNotice {
  readonly listName: string;
  readonly groupName: string;
  readonly count: number;
}

export interface NormalizedWatchlists {
  readonly lists: readonly Watchlist[];
  readonly changed: boolean;
  readonly cappedMerges: readonly WatchlistNormalizationNotice[];
}

export function normalizeWatchlists(
  lists: readonly Watchlist[],
  newId: LooseGroupId = looseGroupIdOf,
): NormalizedWatchlists {
  let changed = false;
  const cappedMerges: WatchlistNormalizationNotice[] = [];
  const taken = new Set(lists.flatMap((list) => list.groups.map((group) => group.id)));
  const next = lists.map((list) => {
    const looseCount = list.groups.length >= MAX_WATCH_GROUPS ? looseSymbols(list).length : 0;
    const normalized = groupLooseSymbols(list, newId, taken);
    if (normalized !== list) {
      changed = true;
      for (const group of normalized.groups) taken.add(group.id);
      if (looseCount > 0) {
        const last = normalized.groups[normalized.groups.length - 1]!;
        cappedMerges.push({ listName: list.name, groupName: last.name, count: looseCount });
      }
    }
    return normalized;
  });
  return { lists: changed ? next : lists, changed, cappedMerges };
}

export function assertGrouped(list: Watchlist): void {
  if (list.groups.length === 0) throw new Error(`관심종목 '${list.name}'에 그룹이 없습니다`);
  const members = new Set(list.symbols);
  if (members.size !== list.symbols.length) throw new Error(`관심종목 '${list.name}'에 중복 종목이 있습니다`);
  const groupIds = new Set<string>();
  const union = new Set<SymbolCode>();
  for (const group of list.groups) {
    if (groupIds.has(group.id)) throw new Error(`관심종목 '${list.name}'에 중복 그룹 ID(${group.id})가 있습니다`);
    groupIds.add(group.id);
    const seen = new Set<SymbolCode>();
    for (const code of group.symbols) {
      if (seen.has(code)) throw new Error(`그룹 '${group.name}'에 중복 종목(${code})이 있습니다`);
      if (!members.has(code)) throw new Error(`그룹 '${group.name}'의 종목(${code})이 목록에 없습니다`);
      seen.add(code);
      union.add(code);
    }
  }
  for (const code of list.symbols) {
    if (!union.has(code)) throw new Error(`관심종목 '${list.name}'의 종목(${code})이 어느 그룹에도 없습니다`);
  }
}

function admitSymbols(
  list: Watchlist,
  codes: readonly SymbolCode[],
  alreadyInTarget: ReadonlySet<SymbolCode>,
  symbolCap: number | null,
  usedSymbols?: ReadonlySet<SymbolCode>,
): { readonly admitted: SymbolCode[]; readonly fresh: SymbolCode[]; readonly blocked: number } {
  const listMembers = new Set(list.symbols);
  const counted = usedSymbols ?? listMembers;
  const remaining = symbolCap === null ? Number.POSITIVE_INFINITY : Math.max(0, symbolCap - counted.size);
  const admitted: SymbolCode[] = [];
  const fresh: SymbolCode[] = [];
  let newlyCounted = 0;
  let blocked = 0;
  for (const code of new Set(codes)) {
    if (alreadyInTarget.has(code)) continue;
    if (listMembers.has(code)) {
      admitted.push(code);
    } else if (counted.has(code)) {
      admitted.push(code);
      fresh.push(code);
    } else if (newlyCounted < remaining) {
      admitted.push(code);
      fresh.push(code);
      newlyCounted += 1;
    } else {
      blocked += 1;
    }
  }
  return { admitted, fresh, blocked };
}

export function putSymbol(
  list: Watchlist,
  code: SymbolCode,
  groupId: string,
  before: SymbolCode | null = null,
  symbolCap: number | null = null,
  usedSymbols?: ReadonlySet<SymbolCode>,
): { list: Watchlist; outcome: PutOutcome } {
  const group = list.groups.find((g) => g.id === groupId);
  if (group === undefined) return { list, outcome: "missing" };
  if (group.symbols.includes(code)) return { list, outcome: "already" };
  const member = list.symbols.includes(code);
  const counted = usedSymbols ?? new Set(list.symbols);
  if (!member && !counted.has(code) && symbolCap !== null && counted.size >= symbolCap) return { list, outcome: "limit" };
  return {
    list: { ...list, symbols: member ? list.symbols : [...list.symbols, code], groups: list.groups.map((g) => g === group ? { ...g, symbols: insertBefore(g.symbols, code, before) } : g) },
    outcome: member ? "joined" : "added",
  };
}

export function putSymbols(
  list: Watchlist,
  codes: readonly SymbolCode[],
  groupId: string,
  symbolCap: number | null = null,
  usedSymbols?: ReadonlySet<SymbolCode>,
): { list: Watchlist; added: number; blocked: number } {
  const group = list.groups.find((g) => g.id === groupId);
  if (!group) return { list, added: 0, blocked: 0 };
  const { admitted, fresh, blocked } = admitSymbols(list, codes, new Set(group.symbols), symbolCap, usedSymbols);
  if (admitted.length === 0) return { list, added: 0, blocked };
  return {
    list: {
      ...list,
      symbols: fresh.length === 0 ? list.symbols : [...list.symbols, ...fresh],
      groups: list.groups.map((g) => (g === group ? { ...g, symbols: [...g.symbols, ...admitted] } : g)),
    },
    added: admitted.length,
    blocked,
  };
}

export function removeSymbol(list: Watchlist, code: SymbolCode): Watchlist {
  if (!list.symbols.includes(code)) return list;
  return { ...list, symbols: list.symbols.filter((c) => c !== code), groups: [...withoutCode(list.groups, code)] };
}

function reorder(codes: readonly SymbolCode[], code: SymbolCode, to: number): readonly SymbolCode[] {
  const from = codes.indexOf(code);
  const target = Math.max(0, Math.min(codes.length - 1, to));
  if (from < 0 || from === target) return codes;
  const next = codes.filter((c) => c !== code);
  next.splice(target, 0, code);
  return next;
}

export function moveSymbol(list: Watchlist, row: WatchRowRef, to: number): Watchlist {
  if (!rowExists(list, row)) return list;
  const group = list.groups.find((g) => g.id === row.groupId);
  if (!group) return list;
  const symbols = reorder(group.symbols, row.code, to);
  return symbols === group.symbols ? list : withGroups(list, (gs) => gs.map((g) => g === group ? { ...g, symbols: [...symbols] } : g));
}

export function moveSymbolBy(list: Watchlist, row: WatchRowRef, step: -1 | 1): Watchlist {
  const group = list.groups.find((g) => g.id === row.groupId);
  if (!group) return list;
  return moveSymbol(list, row, group.symbols.indexOf(row.code) + step);
}

const canAddGroup = (list: Watchlist, id: string): boolean => list.groups.length < MAX_WATCH_GROUPS && !list.groups.some((g) => g.id === id);

const insertGroup = (list: Watchlist, at: number, group: WatchGroup): Watchlist =>
  ({ ...list, groups: [...list.groups.slice(0, at), group, ...list.groups.slice(at)] });

export type MemoPlace = { readonly after: string } | { readonly before: string } | null;

export function addMemo(list: Watchlist, id: string, place: MemoPlace, codes: readonly SymbolCode[] = []): Watchlist {
  if (!canAddGroup(list, id)) return list;
  const members = [...new Set(codes)].filter((c) => list.symbols.includes(c));
  const at = place === null ? -1 : list.groups.findIndex((g) => g.id === ("after" in place ? place.after : place.before));
  return insertGroup(list, at < 0 ? list.groups.length : at + (place !== null && "after" in place ? 1 : 0), { id, name: "", symbols: members });
}

export function addMemoAboveRow(list: Watchlist, row: WatchRowRef, id: string): Watchlist {
  if (!canAddGroup(list, id)) return list;
  const group = list.groups.find((g) => g.id === row.groupId);
  const at = group?.symbols.indexOf(row.code) ?? -1;
  if (group === undefined || at < 0) return list;
  const above = withGroups(list, (gs) => gs.map((g) => (g === group ? { ...g, symbols: g.symbols.slice(0, at) } : g)));
  return insertGroup(above, above.groups.findIndex((g) => g.id === group.id) + 1, { id, name: "", symbols: group.symbols.slice(at) });
}

export interface MemoContent {
  readonly name: string;
  readonly icon: string | undefined;
}

const memoText = (typed: string): string => [...typed.trim()].slice(0, MAX_WATCH_MEMO).join("").trim();

export function editMemo(list: Watchlist, id: string, { name, icon }: MemoContent): Watchlist {
  const text = memoText(name);
  if (!list.groups.some((g) => g.id === id && (g.name !== text || g.icon !== icon))) return list;
  return withGroups(list, (gs) => gs.map((g) => (g.id === id ? { id, name: text, ...(icon === undefined ? {} : { icon }), symbols: g.symbols } : g)));
}

export function removeMemo(list: Watchlist, id: string, above: string | null): Watchlist {
  if (above !== null) return deleteGroup(list, id, { moveTo: above });
  const vacant = list.groups.length > 1 && list.groups.some((g) => g.id === id && g.symbols.length === 0);
  return vacant ? deleteGroup(list, id) : editMemo(list, id, { name: "", icon: undefined });
}

export type RowStep = -1 | 1 | "top";

export function moveRowInCell(list: Watchlist, cell: readonly string[], row: WatchRowRef, step: RowStep): { readonly list: Watchlist; readonly row: WatchRowRef } | null {
  const at = cell.indexOf(row.groupId);
  const symbols = list.groups.find((g) => g.id === row.groupId)?.symbols ?? [];
  const index = symbols.indexOf(row.code);
  if (at < 0 || index < 0) return null;
  const within = step === "top" ? at === 0 : index + step >= 0 && index + step < symbols.length;
  if (within) {
    const next = moveSymbol(list, row, step === "top" ? 0 : index + step);
    return next === list ? null : { list: next, row };
  }
  const groupId = cell[step === "top" ? 0 : at + step];
  if (groupId === undefined) return null;
  const before = step === -1 ? null : (list.groups.find((g) => g.id === groupId)?.symbols[0] ?? null);
  const dropped = dropRow(list, row, { groupId, before }, step === "top" ? "move-merging" : "move");
  return "list" in dropped ? { list: dropped.list, row: { code: row.code, groupId } } : null;
}

export type MemoSpot = { readonly groupId: string; readonly code: SymbolCode | null } | null;

type CellLine = { readonly memo: WatchGroup; readonly code: null } | { readonly memo: WatchGroup; readonly code: SymbolCode };

const cellLines = (list: Watchlist, cell: readonly string[], folded: readonly string[]): CellLine[] =>
  cell.flatMap((id) => {
    const memo = list.groups.find((g) => g.id === id);
    if (memo === undefined) return [];
    return [{ memo, code: null }, ...(folded.includes(id) ? [] : memo.symbols.map((code) => ({ memo, code })))];
  });

const spotOf = (line: CellLine | undefined): MemoSpot => (line === undefined ? null : { groupId: line.memo.id, code: line.code });

const lineAt = (lines: readonly CellLine[], spot: MemoSpot): number =>
  spot === null ? lines.length : lines.findIndex((line) => line.memo.id === spot.groupId && line.code === spot.code);

export function spotAfter(list: Watchlist, cell: readonly string[], folded: readonly string[], spot: MemoSpot): MemoSpot {
  const lines = cellLines(list, cell, folded);
  const at = lineAt(lines, spot);
  return at < 0 ? null : spotOf(lines[at + 1]);
}

export function memoSpotBy(list: Watchlist, cell: readonly string[], folded: readonly string[], id: string, step: -1 | 1): MemoSpot | undefined {
  const lines = cellLines(list, cell, folded);
  const at = lineAt(lines, { groupId: id, code: null });
  if (at < 0) return undefined;
  const firstRow = isBlankMemo(lines[0]!.memo) ? 1 : 0;
  if (step < 0) return at <= firstRow ? undefined : spotOf(lines[at - 1]);
  return at + 1 >= lines.length ? undefined : spotOf(lines[at + 2]);
}

export interface MovedMemo {
  readonly list: Watchlist;
  readonly cell: readonly string[];
}

export function moveMemo(list: Watchlist, cell: readonly string[], folded: readonly string[], id: string, before: MemoSpot, spareId: string): MovedMemo | null {
  const lines = cellLines(list, cell, folded);
  const from = lineAt(lines, { groupId: id, code: null });
  const to = lineAt(lines, before);
  if (from < 0 || to < 0 || to === from || to === from + 1) return null;
  const moving = lines[from]!;
  const order = lines.flatMap((line, at) => (at === from ? [] : at === to ? [moving, line] : [line]));
  if (to === lines.length) order.push(moving);
  const rebuilt: { id: string; memo: WatchGroup | null; symbols: SymbolCode[] }[] = [];
  for (const line of order) {
    if (line.code === null) rebuilt.push({ id: line.memo.id, memo: line.memo, symbols: folded.includes(line.memo.id) ? [...line.memo.symbols] : [] });
    else {
      if (rebuilt.length === 0) rebuilt.push({ id: spareId, memo: null, symbols: [] });
      const symbols = rebuilt.at(-1)!.symbols;
      if (!symbols.includes(line.code)) symbols.push(line.code);
    }
  }
  const lead = rebuilt[0]!;
  if (rebuilt.length > 1 && lead.symbols.length === 0 && lead.memo !== null && isBlankMemo(lead.memo)) rebuilt.shift();
  if (list.groups.length - lines.filter((line) => line.code === null).length + rebuilt.length > MAX_WATCH_GROUPS) return null;
  const next = rebuilt.map(({ id: groupId, memo, symbols }): WatchGroup => ({ ...(memo ?? { id: groupId, name: "" }), symbols }));
  const inCell = new Set(cell);
  const queue = [...next];
  let slots = list.groups.filter((g) => inCell.has(g.id)).length;
  const groups = list.groups.flatMap((g) => {
    if (!inCell.has(g.id)) return [g];
    slots -= 1;
    return slots === 0 ? queue.splice(0) : queue.splice(0, 1);
  });
  return { list: { ...list, groups }, cell: next.map((g) => g.id) };
}

export function createGroupWithSymbols(
  list: Watchlist,
  id: string,
  name: string,
  codes: readonly SymbolCode[],
  symbolCap: number | null = null,
  usedSymbols?: ReadonlySet<SymbolCode>,
): { list: Watchlist; created: boolean; added: number; blocked: number } {
  if (!canAddGroup(list, id)) return { list, created: false, added: 0, blocked: 0 };
  const { admitted, fresh, blocked } = admitSymbols(list, codes, new Set(), symbolCap, usedSymbols);
  if (codes.length > 0 && admitted.length === 0 && blocked > 0) {
    return { list, created: false, added: 0, blocked };
  }
  return {
    list: {
      ...list,
      symbols: fresh.length === 0 ? list.symbols : [...list.symbols, ...fresh],
      groups: [...list.groups, { id, name, symbols: admitted }],
    },
    created: true,
    added: admitted.length,
    blocked,
  };
}

export function moveGroupBefore(list: Watchlist, id: string, before: string | null): Watchlist {
  const group = list.groups.find((g) => g.id === id);
  if (!group || before === id) return list;
  const groups = list.groups.filter((g) => g !== group);
  const at = before === null ? groups.length : groups.findIndex((g) => g.id === before);
  if (at < 0) return list;
  groups.splice(at, 0, group);
  return groups.every((g, index) => g === list.groups[index]) ? list : { ...list, groups };
}

export interface DeleteGroupOptions {
  readonly moveTo?: string | null;
}

export function deleteGroup(list: Watchlist, id: string, options?: DeleteGroupOptions): Watchlist {
  if (list.groups.length <= 1) return list;
  const group = list.groups.find((g) => g.id === id);
  if (!group) return list;
  const moveTo = options?.moveTo ?? null;
  if (moveTo !== null) {
    if (moveTo === id) return list;
    const target = list.groups.find((g) => g.id === moveTo);
    if (!target) return list;
    const merged = addSymbols(target.symbols, group.symbols);
    return {
      ...list,
      groups: list.groups
        .filter((g) => g !== group)
        .map((g) => (g === target ? { ...g, symbols: merged === g.symbols ? g.symbols : [...merged] } : g)),
    };
  }
  const groups = list.groups.filter((g) => g !== group);
  const shared = new Set(groups.flatMap((g) => g.symbols));
  const gone = new Set(group.symbols.filter((c) => !shared.has(c)));
  return { ...list, symbols: list.symbols.filter((c) => !gone.has(c)), groups };
}

function leaveGroup(list: Watchlist, groupId: string, code: SymbolCode): Watchlist {
  return withGroups(list, (gs) => gs.map((g) => (g.id === groupId ? { ...g, symbols: g.symbols.filter((c) => c !== code) } : g)));
}

export function removeRow(list: Watchlist, row: WatchRowRef): Watchlist {
  if (!rowExists(list, row)) return list;
  const next = leaveGroup(list, row.groupId, row.code);
  const stillGrouped = next.groups.some((g) => g.symbols.includes(row.code));
  return stillGrouped ? next : { ...next, symbols: next.symbols.filter((c) => c !== row.code) };
}

export interface DropTarget {
  groupId: string;
  before: SymbolCode | null;
}

export type DropHow = "move" | "copy" | "move-merging";
export type DropRefusal = "missing" | "same-group" | "already-in-group";
export type DropResult = { list: Watchlist } | { refusal: DropRefusal };

export function dropRow(list: Watchlist, row: WatchRowRef, target: DropTarget, how: DropHow): DropResult {
  if (!rowExists(list, row)) return { refusal: "missing" };
  if (row.groupId === target.groupId) return { refusal: "same-group" };
  const group = list.groups.find((g) => g.id === target.groupId);
  if (!group) return { refusal: "missing" };
  const leaving = how === "copy" ? list : leaveGroup(list, row.groupId, row.code);
  if (group.symbols.includes(row.code)) return how === "move-merging" ? { list: leaving } : { refusal: "already-in-group" };
  const joined = insertBefore(group.symbols, row.code, target.before);
  return { list: withGroups(leaving, (gs) => gs.map((g) => g.id === group.id ? { ...g, symbols: joined } : g)) };
}

export type WatchlistNameValidation =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly reason: "empty" | "too_long" | "duplicate" };

export function validateWatchlistName(lists: readonly Watchlist[], raw: string, excludeId?: string): WatchlistNameValidation {
  const name = raw.trim();
  const length = [...name].length;
  if (length === 0) return { ok: false, reason: "empty" };
  if (length > MAX_WATCHLIST_NAME) return { ok: false, reason: "too_long" };
  if (lists.some((list) => list.id !== excludeId && list.name === name)) return { ok: false, reason: "duplicate" };
  return { ok: true, name };
}

export function createList(lists: readonly Watchlist[], id: string, name: string, firstGroupId: string): Watchlist[] | null {
  if (lists.length >= MAX_WATCHLISTS || lists.some((list) => list.id === id)) return null;
  const checked = validateWatchlistName(lists, name);
  if (!checked.ok) return null;
  return [...lists, { id, name: checked.name, symbols: [], groups: [{ id: firstGroupId, name: DEFAULT_WATCH_GROUP_NAME, symbols: [] }] }];
}

export function renameList(lists: readonly Watchlist[], id: string, name: string): Watchlist[] | null {
  const current = lists.find((list) => list.id === id);
  if (!current) return null;
  const checked = validateWatchlistName(lists, name, id);
  if (!checked.ok) return null;
  return lists.map((list) => (list.id === id ? { ...list, name: checked.name } : list));
}

export function deleteList(lists: readonly Watchlist[], id: string): Watchlist[] | null {
  if (lists.length <= 1 || !lists.some((list) => list.id === id)) return null;
  return lists.filter((list) => list.id !== id);
}

export function reconcileListSymbols(existing: readonly SymbolCode[], groups: readonly WatchGroup[]): SymbolCode[] {
  const present = new Set(groups.flatMap((group) => group.symbols));
  const kept: SymbolCode[] = [];
  const seen = new Set<SymbolCode>();
  for (const code of existing) {
    if (present.has(code) && !seen.has(code)) {
      seen.add(code);
      kept.push(code);
    }
  }
  for (const code of present) {
    if (!seen.has(code)) {
      seen.add(code);
      kept.push(code);
    }
  }
  return kept;
}

export function dropRowAcrossLists(
  lists: readonly Watchlist[],
  fromListId: string,
  row: WatchRowRef,
  toListId: string,
  targetGroupId: string,
  before: SymbolCode | null,
  how: "copy" | "move",
): { kind: "ok"; lists: Watchlist[] } | { kind: "refused"; reason: "already" | "missing" } {
  if (fromListId === toListId) return { kind: "refused", reason: "missing" };
  const fromList = lists.find((list) => list.id === fromListId);
  const toList = lists.find((list) => list.id === toListId);
  if (!fromList || !toList || !rowExists(fromList, row)) return { kind: "refused", reason: "missing" };
  const targetGroup = toList.groups.find((group) => group.id === targetGroupId);
  if (!targetGroup) return { kind: "refused", reason: "missing" };
  if (targetGroup.symbols.includes(row.code)) return { kind: "refused", reason: "already" };
  const nextTo: Watchlist = {
    ...toList,
    symbols: toList.symbols.includes(row.code) ? toList.symbols : [...toList.symbols, row.code],
    groups: toList.groups.map((group) => (group === targetGroup ? { ...group, symbols: insertBefore(group.symbols, row.code, before) } : group)),
  };
  const nextFrom = how === "move" ? removeRow(fromList, row) : fromList;
  return {
    kind: "ok",
    lists: lists.map((list) => (list.id === toListId ? nextTo : list.id === fromListId ? nextFrom : list)),
  };
}

export function moveMemoAcrossLists(
  lists: readonly Watchlist[],
  fromListId: string,
  groupId: string,
  toListId: string,
  beforeGroupId: string | null,
  fallbackGroupId: string,
): { kind: "ok"; lists: Watchlist[] } | { kind: "refused"; reason: "missing" | "limit" } {
  if (fromListId === toListId) return { kind: "refused", reason: "missing" };
  const fromList = lists.find((list) => list.id === fromListId);
  const toList = lists.find((list) => list.id === toListId);
  if (!fromList || !toList) return { kind: "refused", reason: "missing" };
  const group = fromList.groups.find((candidate) => candidate.id === groupId);
  if (!group) return { kind: "refused", reason: "missing" };
  if (toList.groups.length >= MAX_WATCH_GROUPS) return { kind: "refused", reason: "limit" };
  const at = beforeGroupId === null ? toList.groups.length : toList.groups.findIndex((candidate) => candidate.id === beforeGroupId);
  if (at < 0) return { kind: "refused", reason: "missing" };
  const nextToGroups = [...toList.groups.slice(0, at), group, ...toList.groups.slice(at)];
  const nextTo: Watchlist = { ...toList, groups: nextToGroups, symbols: reconcileListSymbols(toList.symbols, nextToGroups) };
  const remainingFrom = fromList.groups.filter((candidate) => candidate.id !== groupId);
  const nextFromGroups = remainingFrom.length === 0 ? [{ id: fallbackGroupId, name: DEFAULT_WATCH_GROUP_NAME, symbols: [] }] : remainingFrom;
  const nextFrom: Watchlist = { ...fromList, groups: nextFromGroups, symbols: reconcileListSymbols(fromList.symbols, nextFromGroups) };
  return {
    kind: "ok",
    lists: lists.map((list) => (list.id === toListId ? nextTo : list.id === fromListId ? nextFrom : list)),
  };
}

export type LegacyWatchWindow = {
  readonly id: string;
  readonly grid?: WatchGrid;
  readonly view?: WatchView;
  readonly list?: string;
};

function cellListIdOf(sourceId: string, index: number, taken: ReadonlySet<string>): string {
  const candidate = (suffix: string) => `${clipToBytes(sourceId, MAX_WATCHLIST_ID_BYTES - utf8.encode(suffix).length)}${suffix}`;
  let id = candidate(`:cell-${index}`);
  for (let n = 2; taken.has(id); n += 1) id = candidate(`:cell-${index}-${n}`);
  return id;
}

function firstMemoName(groups: readonly WatchGroup[]): string | null {
  for (const group of groups) {
    const candidate = [...group.name.trim()].slice(0, MAX_WATCHLIST_NAME).join("").trim();
    if (candidate !== "") return candidate;
  }
  return null;
}

function deduplicateSlots(slots: readonly (string | null)[]): (string | null)[] {
  const seen = new Set<string>();
  return slots.map((id) => {
    if (id === null || seen.has(id)) return null;
    seen.add(id);
    return id;
  });
}

export function migrateWindowGrid(raw: Omit<LegacyWatchWindow, "id">, lists: readonly Watchlist[]): WatchGrid | undefined {
  if (raw.grid?.slots !== undefined) return normalizeWatchGrid(raw.grid);
  if (raw.list !== undefined && lists.some((list) => list.id === raw.list)) {
    return { cols: 1, rows: 1, slots: [raw.list] };
  }
  const base = normalizeWatchGrid(raw.grid) ?? watchGridFromView(raw.view);
  if (base === undefined) return undefined;
  const groupToList = new Map<string, string>();
  const allGroupIds: string[] = [];
  for (const list of lists) {
    for (const group of list.groups) {
      groupToList.set(group.id, list.id);
      allGroupIds.push(group.id);
    }
  }
  const placement = placeWatchGroups(base, allGroupIds);
  const rawSlots = placement.map((cell) => {
    for (const groupId of cell) {
      const listId = groupToList.get(groupId);
      if (listId !== undefined) return listId;
    }
    return null;
  });
  return normalizeWatchGrid({ cols: base.cols, rows: base.rows, slots: deduplicateSlots(rawSlots) });
}

export function migrateWatchlistToCellLists(
  source: Watchlist,
  windows: readonly LegacyWatchWindow[],
  newListId?: (index: number, taken: ReadonlySet<string>) => string,
): { readonly lists: readonly Watchlist[]; readonly windowGrids: ReadonlyMap<string, WatchGrid>; readonly changed: boolean } {
  if (windows.length === 0) {
    const name = firstMemoName(source.groups) ?? `${DEFAULT_WATCHLIST_PREFIX}1`;
    const list: Watchlist = {
      id: source.id,
      name,
      symbols: reconcileListSymbols(source.symbols, source.groups),
      groups: [...source.groups],
    };
    return { lists: [list], windowGrids: new Map(), changed: !sameWatchlist(source, list) };
  }
  const groupById = new Map(source.groups.map((group) => [group.id, group]));
  const allGroupIds = source.groups.map((group) => group.id);
  let primary = {
    window: windows[0]!,
    grid: normalizeWatchGrid(windows[0]!.grid) ?? watchGridFromView(windows[0]!.view) ?? DEFAULT_WATCH_GRID,
    placement: [] as readonly (readonly string[])[],
    visible: -1,
  };
  for (const window of windows) {
    const grid = normalizeWatchGrid(window.grid) ?? watchGridFromView(window.view) ?? DEFAULT_WATCH_GRID;
    const placement = placeWatchGroups(grid, allGroupIds);
    const visible = placement.slice(0, watchCellCount(grid)).reduce((count, cell) => count + cell.length, 0);
    if (visible > primary.visible) primary = { window, grid, placement, visible };
  }
  const buckets: { groups: WatchGroup[]; forcedName?: string }[] = [];
  const cellToBucket = new Map<number, number>();
  const placedIds = new Set<string>();
  primary.placement.forEach((cell, cellIndex) => {
    const groups = cell.map((id) => groupById.get(id)).filter((group): group is WatchGroup => group !== undefined);
    if (groups.length === 0) return;
    cellToBucket.set(cellIndex, buckets.length);
    buckets.push({ groups });
    for (const group of groups) placedIds.add(group.id);
  });
  const hiddenSet = new Set(primary.grid.hidden ?? []);
  const hiddenGroups = source.groups.filter((group) => hiddenSet.has(group.id) && !placedIds.has(group.id));
  if (hiddenGroups.length > 0) buckets.push({ groups: hiddenGroups, forcedName: REMAINDER_WATCHLIST_NAME });
  if (buckets.length > MAX_WATCHLISTS) {
    const last = buckets[MAX_WATCHLISTS - 1]!;
    for (let index = MAX_WATCHLISTS; index < buckets.length; index += 1) {
      last.groups.push(...buckets[index]!.groups);
    }
    for (const [cellIndex, bucketIndex] of cellToBucket) {
      if (bucketIndex >= MAX_WATCHLISTS) cellToBucket.set(cellIndex, MAX_WATCHLISTS - 1);
    }
    buckets.length = MAX_WATCHLISTS;
  }
  if (buckets.length === 0) buckets.push({ groups: [...source.groups] });
  const takenIds = new Set<string>([source.id]);
  const lists: Watchlist[] = [];
  buckets.forEach((bucket, index) => {
    const base = bucket.forcedName ?? firstMemoName(bucket.groups) ?? `${DEFAULT_WATCHLIST_PREFIX}${index + 1}`;
    const name = listNameFrom(lists, base);
    const id = index === 0 ? source.id : (newListId ? newListId(index, takenIds) : cellListIdOf(source.id, index, takenIds));
    takenIds.add(id);
    lists.push({ id, name, symbols: reconcileListSymbols(source.symbols, bucket.groups), groups: bucket.groups });
  });
  const windowGrids = new Map<string, WatchGrid>();
  const primarySlots = deduplicateSlots(Array.from({ length: primary.placement.length }, (_, cellIndex) => {
    const bucketIndex = cellToBucket.get(cellIndex);
    return bucketIndex === undefined ? null : lists[bucketIndex]!.id;
  }));
  const primaryNext = normalizeWatchGrid({ cols: primary.grid.cols, rows: primary.grid.rows, slots: primarySlots });
  if (primaryNext !== undefined) windowGrids.set(primary.window.id, primaryNext);
  for (const window of windows) {
    if (window.id === primary.window.id) continue;
    const migrated = migrateWindowGrid(window, lists);
    if (migrated !== undefined) windowGrids.set(window.id, migrated);
  }
  const changed = lists.length !== 1
    || !sameWatchlist(source, lists[0]!)
    || windows.some((window) => !sameWatchGrid(window.grid, windowGrids.get(window.id)));
  return { lists, windowGrids, changed };
}

interface Named {
  id: string;
  name: string;
}

export function listNameFrom(lists: readonly { readonly name: string }[], base: string): string {
  const taken = new Set(lists.map((l) => l.name));
  const cut = (room: number) => [...base.trim()].slice(0, room).join("").trim();
  const whole = cut(MAX_WATCHLIST_NAME);
  if (!taken.has(whole)) return whole;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const name = cut(MAX_WATCHLIST_NAME - suffix.length) + suffix;
    if (!taken.has(name)) return name;
  }
}

const isCodes = (x: unknown): x is SymbolCode[] => Array.isArray(x) && x.every((s) => typeof s === "string");

const isNamedCodes = (x: unknown): x is Named & { symbols: SymbolCode[] } =>
  typeof x === "object" && x !== null && "id" in x && typeof x.id === "string" && "name" in x && typeof x.name === "string" && "symbols" in x && isCodes(x.symbols);

export function parseWatchlists(x: unknown): Watchlist[] | null {
  if (!Array.isArray(x) || x.length === 0 || !x.every(isNamedCodes)) return null;
  const lists: Watchlist[] = [];
  for (const l of x) {
    const groups: unknown = "groups" in l ? l.groups : [];
    if (!Array.isArray(groups) || !groups.every(isNamedCodes)) return null;
    const members = new Set(l.symbols);
    lists.push({
      id: l.id,
      name: l.name,
      symbols: [...members],
      groups: groups.map((g) => ({ id: g.id, name: g.name, ...("icon" in g && typeof g.icon === "string" ? { icon: g.icon } : {}), symbols: [...new Set(g.symbols)].filter((c) => members.has(c)) })),
    });
  }
  return lists;
}
