import type { WatchGroup } from "../../api/generated/WatchGroup";
import { useWatchlist } from "../../stores/watchlist";
import { useWatchGroupLabels } from "../watch/useWatchGroupLabels";

export function useWatchlistImport(): readonly WatchGroup[] {
  const list = useWatchlist();
  const labelOf = useWatchGroupLabels(list);
  return list.groups.filter((group) => group.symbols.length > 0 || group.name !== "").map((group) => ({ ...group, name: labelOf(group) }));
}
