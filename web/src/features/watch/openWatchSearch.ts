import type { Watchlist } from "../../api/generated/Watchlist";
import { defaultPutGroup } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";

export function openWatchSearch(list: Watchlist): void {
  const groupId = defaultPutGroup(list) ?? list.groups[0]?.id;
  if (groupId === undefined) return;
  useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId });
}
