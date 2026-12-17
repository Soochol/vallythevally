import type { WatchGroup } from "../../api/generated/WatchGroup";
import { useSymbolInfos } from "../../api/queries";
import { MAX_THEME_NAME_CHARS } from "../../lib/heatmapThemes";
import { isBlankMemo, watchGroupLabel, WATCHLIST_TITLE } from "../../lib/watchlist";
import { useWatchlists } from "../../stores/watchlist";

export function useWatchlistImport(): readonly WatchGroup[] {
  const lists = useWatchlists();
  const firsts = lists.flatMap((list) => list.groups.flatMap((group) => (group.name === "" ? group.symbols.slice(0, 1) : [])));
  const names = new Map(useSymbolInfos([...new Set(firsts)]).map((info) => [info.code, info.name]));
  const multiple = lists.length > 1;
  const entries = lists.flatMap((list) =>
    list.groups
      .filter((group) => group.symbols.length > 0 || group.name !== "")
      .map((group) => ({
        listName: list.name,
        group,
        label: list.groups.length === 1 && isBlankMemo(group)
          ? (multiple ? list.name : WATCHLIST_TITLE)
          : watchGroupLabel(group, (code) => names.get(code) ?? code),
      })),
  );
  if (!multiple) {
    return entries.map(({ group, label }) => ({ ...group, name: label }));
  }
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1);
  return entries.map(({ listName, group, label }) => {
    const qualified = (counts.get(label) ?? 0) > 1 ? `${listName} · ${label}` : label;
    const truncated = [...qualified].slice(0, MAX_THEME_NAME_CHARS).join("").trim();
    return { ...group, name: truncated };
  });
}
