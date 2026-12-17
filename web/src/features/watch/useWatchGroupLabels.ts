import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { useSymbolInfos } from "../../api/queries";
import { isBlankMemo, watchGroupLabel, WATCHLIST_TITLE } from "../../lib/watchlist";

export function useWatchGroupLabels(list: Watchlist): (group: WatchGroup) => string {
  const firsts = list.groups.flatMap((group) => (group.name === "" ? group.symbols.slice(0, 1) : []));
  const names = new Map(useSymbolInfos([...new Set(firsts)]).map((info) => [info.code, info.name]));
  return (group) =>
    list.groups.length === 1 && isBlankMemo(group) ? WATCHLIST_TITLE : watchGroupLabel(group, (code) => names.get(code) ?? code);
}
