import type { Watchlist } from "../../api/generated/Watchlist";
import { defaultPutGroup } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";

export function openWatchSearch(list: Watchlist): void {
  const { putTarget, openSearch } = useSelectionStore.getState();
  const remembered = putTarget?.listId === list.id ? putTarget.groupId : null;
  openSearch("watch", { listId: list.id, groupId: defaultPutGroup(list, remembered) ?? list.groups[0]!.id });
}
