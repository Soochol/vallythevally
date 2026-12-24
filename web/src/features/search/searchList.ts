import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { SearchResult, SymbolSearchFilters } from "../../api/queries";

export type SearchGroup = "watch" | "recent" | "etf" | "result";

export interface SearchRow {
  info: SymbolInfo;
  group: SearchGroup;
}

export interface SearchList {
  rows: SearchRow[];
  /** 행을 Enter나 클릭으로 열 수 있는가. 이전 검색어의 결과가 남아 있는 동안은 거짓이다. */
  selectable: boolean;
  empty: boolean;
}

export interface SearchListOptions {
  readonly recentFirst?: boolean;
}

export const GROUP_LABEL: Record<SearchGroup, string> = { watch: "관심종목", recent: "최근 본 종목", etf: "ETF", result: "검색 결과" };

const FIRST_SYMBOL_LIMIT = 8;

export function firstSymbolRows({ watch, recent }: { watch: readonly SymbolInfo[]; recent: readonly SymbolInfo[] }, currentCode: string | null): SearchRow[] {
  const rowsOf = (infos: readonly SymbolInfo[], group: SearchGroup) =>
    infos.filter(({ code }) => code !== currentCode).slice(0, FIRST_SYMBOL_LIMIT).map((info): SearchRow => ({ info, group }));
  const recentRows = rowsOf(recent, "recent");
  return recentRows.length > 0 ? recentRows : rowsOf(watch, "watch");
}

export function searchList(
  query: string,
  empty: { watch: SymbolInfo[]; recent: SymbolInfo[] },
  result: SearchResult | undefined,
  filters: SymbolSearchFilters = {},
  options: SearchListOptions = {},
): SearchList {
  if (query === "") {
    if (options.recentFirst) {
      const seenRecent = new Set(empty.recent.map((info) => info.code));
      const rows = [
        ...empty.recent.map((info): SearchRow => ({ info, group: "recent" })),
        ...empty.watch.filter((info) => !seenRecent.has(info.code)).map((info): SearchRow => ({ info, group: "watch" })),
      ];
      return { rows, selectable: true, empty: true };
    }
    const watched = new Set(empty.watch.map((info) => info.code));
    const rows = [
      ...empty.watch.map((info): SearchRow => ({ info, group: "watch" })),
      ...empty.recent.filter((info) => !watched.has(info.code)).map((info): SearchRow => ({ info, group: "recent" })),
    ];
    return { rows, selectable: true, empty: true };
  }
  return {
    rows: (result?.rows ?? []).map((info) => ({ info, group: "result" })),
    selectable: result?.q === query && result.filters.market === filters.market && result.filters.kind === filters.kind,
    empty: false,
  };
}
