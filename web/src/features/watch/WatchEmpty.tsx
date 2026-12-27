import type { Watchlist } from "../../api/generated/Watchlist";
import { WATCH_PACKS } from "../../lib/watchPacks";
import { EmptyState } from "../overlay/State";
import { Kbd } from "../ui/Kbd";
import { applyWatchPackToList } from "./watchlistEdits";
import { openWatchSearch } from "./openWatchSearch";
import { useWatchlistUnread, WatchlistUnread } from "./WatchlistUnread";

export function WatchEmpty({ list }: { list: Watchlist }) {
  const unread = useWatchlistUnread();
  if (unread) return <WatchlistUnread />;
  return (
    <EmptyState title="관심종목이 없습니다">
      <p>
        <Kbd variant="box">/</Kbd> 키로 종목을 찾을 수 있습니다
      </p>
      <button type="button" className="btn-line mt-3" onClick={() => openWatchSearch(list)}>종목 넣기</button>
      <div className="mt-4 flex flex-wrap justify-center gap-1" role="group" aria-label="관심종목 묶음 넣기">
        {WATCH_PACKS.map((pack) => (
          <button
            key={pack.id}
            type="button"
            data-watch-pack={pack.id}
            className="ui-chip phone:min-h-[var(--touch-min)]"
            onClick={() => applyWatchPackToList(list.id, pack)}
          >
            + {pack.name} {pack.codes.length}
          </button>
        ))}
      </div>
    </EmptyState>
  );
}
