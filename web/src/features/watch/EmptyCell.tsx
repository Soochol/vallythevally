import type { Watchlist } from "../../api/generated/Watchlist";
import { cellOfList } from "../../layout/windows/watchGrid";
import { MAX_WATCHLISTS } from "../../lib/watchlist";
import { watchlistNameError } from "./listActions";

interface EmptyCellProps {
  readonly lists: readonly Watchlist[];
  readonly slots: readonly (string | null)[];
  readonly cellCount: number;
  readonly onPick: (listId: string) => void;
  readonly onCreate: () => void;
}

export function EmptyCell({ lists, slots, cellCount, onPick, onCreate }: EmptyCellProps) {
  const unshown = lists.filter((list) => cellOfList(slots, cellCount, list.id) === null);
  const atLimit = lists.length >= MAX_WATCHLISTS;
  return (
    <div className="watch-cell-empty">
      <p className="watch-cell-empty-title">
        {unshown.length > 0 ? "이 칸에서 볼 목록" : "모든 목록이 다른 칸에 있습니다"}
      </p>
      {unshown.map((list) => (
        <button
          key={list.id}
          type="button"
          className="watch-cell-empty-btn"
          onClick={() => onPick(list.id)}
        >
          <span className="truncate">{list.name}</span>
          <span className="watch-cell-empty-count">{list.symbols.length}종목</span>
        </button>
      ))}
      <button
        type="button"
        className="watch-cell-empty-btn"
        disabled={atLimit}
        title={atLimit ? watchlistNameError("limit") : undefined}
        onClick={onCreate}
      >
        <span>+ 새 목록</span>
        {atLimit && <span className="watch-cell-empty-count">최대 {MAX_WATCHLISTS}개</span>}
      </button>
    </div>
  );
}
