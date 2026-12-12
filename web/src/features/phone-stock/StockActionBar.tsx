import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { isIndexCode } from "../../lib/symbol";
import { defaultPutGroup } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { exitActiveReplay } from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { useActiveWatchlist, useWatchlistStore } from "../../stores/watchlist";
import { useReplayToolbarMode } from "../book-replay/ReplayMorph";
import { BellIcon, ClockIcon, StarIcon, TargetIcon } from "../../ui/icons";
import { putSymbolWithToast } from "../watch/groupActions";

export interface StockActionBarProps {
  readonly symbol: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly alertLineCount: number;
  readonly onOpenAlertsTab: () => void;
  readonly onOpenPriceAlert: () => void;
}

export function StockActionBar({
  symbol,
  info,
  alertLineCount,
  onOpenAlertsTab,
  onOpenPriceAlert,
}: StockActionBarProps) {
  const activeList = useActiveWatchlist();
  const inWatchlist = activeList.symbols.includes(symbol);
  const isIndex = isIndexCode(symbol);
  const replayMode = useReplayToolbarMode();
  const replayAvailable = replayMode !== null && !isIndex;
  const replayActive = replayMode === "explore" || replayMode === "tick";

  const toggleWatchlist = () => {
    if (inWatchlist) {
      useWatchlistStore.getState().remove(activeList.id, symbol);
      useSelectionStore.getState().showToast(`${activeList.name}에서 뺐습니다: ${info?.name ?? symbol}`);
      return;
    }
    const targetInfo: SymbolInfo = info ?? {
      code: symbol,
      name: symbol,
      market: "kospi",
      kind: isIndex ? "index" : "common",
      nxtEnabled: false,
    };
    const groupId = defaultPutGroup(activeList, null) ?? activeList.groups[0]?.id;
    if (!groupId) return;
    putSymbolWithToast(activeList, targetInfo, groupId);
  };

  const toggleReplay = () => {
    if (!replayAvailable) {
      useSelectionStore.getState().showToast("이 종목에서는 복기를 사용할 수 없습니다");
      return;
    }
    if (replayActive) {
      exitActiveReplay();
      return;
    }
    useUiStore.getState().setBookReplay(true);
  };

  return (
    <div
      role="toolbar"
      aria-label="종목 행동 막대"
      data-testid="phone-stock-action-bar"
      className="phone-stock-action-bar"
    >
      <button
        type="button"
        className="phone-stock-action-btn"
        aria-pressed={inWatchlist}
        onClick={toggleWatchlist}
      >
        <StarIcon size={20} />
        <span>{inWatchlist ? "관심 중" : "관심"}</span>
      </button>

      <button
        type="button"
        className="phone-stock-action-btn"
        onClick={onOpenAlertsTab}
      >
        <BellIcon size={20} />
        <span>알림 걸기</span>
      </button>

      <button
        type="button"
        className="phone-stock-action-btn"
        data-testid="phone-replay-toggle"
        aria-pressed={replayActive}
        disabled={!replayAvailable}
        onClick={toggleReplay}
      >
        <ClockIcon size={20} />
        <span>복기</span>
      </button>

      <button
        type="button"
        className="phone-stock-action-btn"
        aria-pressed={alertLineCount > 0}
        onClick={onOpenPriceAlert}
      >
        <TargetIcon size={20} />
        <span>{alertLineCount > 0 ? `알림선 ${alertLineCount}` : "가격 알림선"}</span>
      </button>
    </div>
  );
}
