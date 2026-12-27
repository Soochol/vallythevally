import { usePersistStore } from "../../stores/persist";
import { ErrorState } from "../overlay/State";

export const WATCHLIST_UNREAD_TITLE = "관심종목을 불러오지 못했습니다";

export const useWatchlistUnread = (): boolean => usePersistStore((s) => s.phase.kind === "offline");

export function WatchlistUnread() {
  return <ErrorState message={WATCHLIST_UNREAD_TITLE} retry={() => location.reload()} />;
}
