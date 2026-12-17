import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WatchGroup } from "../api/generated/WatchGroup";
import type { Watchlist } from "../api/generated/Watchlist";

export const MAX_WATCHLISTS = 20;
export const MAX_WATCHLIST_NAME = 20;
export const MAX_WATCH_GROUPS = 100;
export const FIRST_WATCHLIST_ID = "01900000-0000-7000-8000-000000000002";
export const FIRST_WATCH_GROUP_ID = "01900000-0000-7000-8000-000000000003";
export const DEFAULT_WATCH_GROUP_NAME = "기본";
export const LOOSE_WATCH_GROUP_NAME = "기타";
export const DEFAULT_WATCHLISTS: readonly Watchlist[] = [
  {
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: [],
    groups: [{ id: FIRST_WATCH_GROUP_ID, name: DEFAULT_WATCH_GROUP_NAME, symbols: [] }],
  },
];

export function createWatchlist(id: string, name: string, groupId: string = crypto.randomUUID()): Watchlist {
  return {
    id,
    name,
    symbols: [],
    groups: [{ id: groupId, name: DEFAULT_WATCH_GROUP_NAME, symbols: [] }],
  };
}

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

const sameCodes = (a: readonly SymbolCode[], b: readonly SymbolCode[]) => a.length === b.length && a.every((c, i) => c === b[i]);

export function sameWatchlist(a: Watchlist, b: Watchlist): boolean {
  return a.id === b.id && a.name === b.name && sameCodes(a.symbols, b.symbols) && a.groups.length === b.groups.length &&
    a.groups.every((g, i) => g.id === b.groups[i]!.id && g.name === b.groups[i]!.name && sameCodes(g.symbols, b.groups[i]!.symbols));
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
  const groupNames = new Set<string>();
  const union = new Set<SymbolCode>();
  for (const group of list.groups) {
    if (groupIds.has(group.id)) throw new Error(`관심종목 '${list.name}'에 중복 그룹 ID(${group.id})가 있습니다`);
    if (groupNames.has(group.name)) throw new Error(`관심종목 '${list.name}'에 중복 그룹 이름(${group.name})이 있습니다`);
    groupIds.add(group.id);
    groupNames.add(group.name);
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

function remainingSymbolSlots(list: Watchlist, symbolCap: number | null): number {
  return symbolCap === null ? Number.POSITIVE_INFINITY : Math.max(0, symbolCap - list.symbols.length);
}

function admitSymbols(
  list: Watchlist,
  codes: readonly SymbolCode[],
  alreadyInTarget: ReadonlySet<SymbolCode>,
  symbolCap: number | null,
): { readonly admitted: SymbolCode[]; readonly fresh: SymbolCode[]; readonly blocked: number } {
  const listMembers = new Set(list.symbols);
  const remaining = remainingSymbolSlots(list, symbolCap);
  const admitted: SymbolCode[] = [];
  const fresh: SymbolCode[] = [];
  let blocked = 0;
  for (const code of new Set(codes)) {
    if (alreadyInTarget.has(code)) continue;
    if (listMembers.has(code)) {
      admitted.push(code);
    } else if (fresh.length < remaining) {
      admitted.push(code);
      fresh.push(code);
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
): { list: Watchlist; outcome: PutOutcome } {
  const group = list.groups.find((g) => g.id === groupId);
  if (group === undefined) return { list, outcome: "missing" };
  if (group.symbols.includes(code)) return { list, outcome: "already" };
  const member = list.symbols.includes(code);
  if (!member && symbolCap !== null && list.symbols.length >= symbolCap) return { list, outcome: "limit" };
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
): { list: Watchlist; added: number; blocked: number } {
  const group = list.groups.find((g) => g.id === groupId);
  if (!group) return { list, added: 0, blocked: 0 };
  const { admitted, fresh, blocked } = admitSymbols(list, codes, new Set(group.symbols), symbolCap);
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

export const nextGroupName = (list: Watchlist): string => nextName(list.groups, "그룹");

export const groupNameProblem = (list: Watchlist, typed: string, self: string | null): string | null =>
  namingProblem(list.groups, typed, self, "같은 이름의 그룹이 있습니다");

export function createGroup(list: Watchlist, id: string, name: string, codes: readonly SymbolCode[] = []): Watchlist {
  if (list.groups.length >= MAX_WATCH_GROUPS || list.groups.some((g) => g.id === id || g.name === name)) return list;
  const members = [...new Set(codes)].filter((c) => list.symbols.includes(c));
  return { ...list, groups: [...list.groups, { id, name, symbols: members }] };
}

export function createGroupWithSymbols(
  list: Watchlist,
  id: string,
  name: string,
  codes: readonly SymbolCode[],
  symbolCap: number | null = null,
): { list: Watchlist; created: boolean; added: number; blocked: number } {
  if (list.groups.length >= MAX_WATCH_GROUPS || list.groups.some((g) => g.id === id || g.name === name)) {
    return { list, created: false, added: 0, blocked: 0 };
  }
  const { admitted, fresh, blocked } = admitSymbols(list, codes, new Set(), symbolCap);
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

export function addSymbolToNewGroup(
  list: Watchlist,
  code: SymbolCode,
  id: string,
  name: string,
  symbolCap: number | null = null,
): Watchlist {
  return createGroupWithSymbols(list, id, name, [code], symbolCap).list;
}

export function renameGroup(list: Watchlist, id: string, name: string): Watchlist {
  if (!list.groups.some((g) => g.id === id && g.name !== name) || list.groups.some((g) => g.name === name)) return list;
  return withGroups(list, (gs) => gs.map((g) => g.id === id ? { ...g, name } : g));
}

export function moveGroupBy(list: Watchlist, id: string, step: -1 | 1): Watchlist {
  const from = list.groups.findIndex((g) => g.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= list.groups.length) return list;
  const groups = [...list.groups];
  [groups[from], groups[to]] = [groups[to]!, groups[from]!];
  return { ...list, groups };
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

export function duplicateWatchlist(original: Watchlist, id: string, name: string, newId: () => string): Watchlist {
  return { id, name, symbols: [...original.symbols], groups: original.groups.map((g) => ({ id: newId(), name: g.name, symbols: [...g.symbols] })) };
}

interface Named {
  id: string;
  name: string;
}

function nextName(items: readonly Named[], prefix: string): string {
  const taken = new Set(items.map((l) => l.name));
  for (let n = 1; ; n++) if (!taken.has(`${prefix} ${n}`)) return `${prefix} ${n}`;
}

export const nextListName = (lists: readonly Watchlist[]): string => nextName(lists, "목록");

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

function namingProblem(items: readonly Named[], typed: string, self: string | null, taken: string): string | null {
  const name = typed.trim();
  if (name === "") return "이름을 입력하세요";
  if ([...name].length > MAX_WATCHLIST_NAME) return `이름은 ${MAX_WATCHLIST_NAME}자까지입니다`;
  if (items.some((l) => l.name === name && l.id !== self)) return taken;
  return null;
}

export const nameProblem = (lists: readonly Watchlist[], typed: string, self: string | null): string | null =>
  namingProblem(lists, typed, self, "같은 이름의 목록이 있습니다");

export type Transfer = "move" | "copy";

export function transferSymbol(
  lists: readonly Watchlist[],
  from: string,
  to: string,
  row: WatchRowRef,
  how: Transfer,
  targetGroupId?: string | null,
  symbolCap: number | null = null,
): { readonly lists: readonly Watchlist[]; readonly blocked: boolean } {
  const source = lists.find((l) => l.id === from);
  const target = lists.find((l) => l.id === to);
  if (from === to || !source || !rowExists(source, row) || target === undefined) return { lists, blocked: false };
  const resolvedGroupId = targetGroupId !== undefined && targetGroupId !== null ? targetGroupId : defaultPutGroup(target);
  const targetGroup = resolvedGroupId === null ? undefined : target.groups.find((g) => g.id === resolvedGroupId);
  if (!targetGroup) return { lists, blocked: false };
  const { code } = row;
  const alreadyInTargetGroup = targetGroup.symbols.includes(code);
  if (how === "copy" && alreadyInTargetGroup) return { lists, blocked: false };
  if (!target.symbols.includes(code) && symbolCap !== null && target.symbols.length >= symbolCap) {
    return { lists, blocked: true };
  }
  return {
    lists: lists.map((l) => {
      if (l.id === to) return alreadyInTargetGroup ? l : putSymbol(l, code, targetGroup.id, null, symbolCap).list;
      if (l.id === from && how === "move") return removeRow(l, row);
      return l;
    }),
    blocked: false,
  };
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
      groups: groups.map((g) => ({ id: g.id, name: g.name, symbols: [...new Set(g.symbols)].filter((c) => members.has(c)) })),
    });
  }
  return lists;
}
