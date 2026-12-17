import type { Watchlist } from "../../api/generated/Watchlist";
import { useSelectionStore } from "../../stores/selection";

export function openWatchSearch(list: Watchlist, shownGroups: readonly string[]): void {
  const { putTarget, openSearch } = useSelectionStore.getState();
  const remembered = putTarget !== null && shownGroups.includes(putTarget.groupId) ? putTarget.groupId : null;
  openSearch("watch", { listId: list.id, groupId: remembered ?? shownGroups[0] ?? list.groups[0]!.id });
}
