import { memo, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DirectionBar, EmptyState } from "../phone-ui";
import {
  buildWhaleProgramGroups,
  formatSignedPairEok,
  type WhaleProgramPairInput,
} from "./flowModel";
import { useWatchlistUnread, WatchlistUnread } from "../watch/WatchlistUnread";

export interface WhaleProgramGroupsProps {
  readonly items: readonly WhaleProgramPairInput[];
  readonly hasWatchlist: boolean;
  readonly onSelectSymbol: (symbol: SymbolCode) => void;
}

export const WhaleProgramGroups = memo(function WhaleProgramGroups({
  items,
  hasWatchlist,
  onSelectSymbol,
}: WhaleProgramGroupsProps) {
  const model = useMemo(() => buildWhaleProgramGroups(items), [items]);
  const unread = useWatchlistUnread();

  return (
    <section
      className="phone-flow-groups-card"
      aria-label="고래 프로그램 비교"
      data-testid="flow-whale-groups"
    >
      {model.totalCount === 0 && unread ? (
        <WatchlistUnread />
      ) : model.totalCount === 0 ? (
        <EmptyState
          kind="none"
          title={hasWatchlist ? "비교할 수급 자료가 아직 없습니다" : "관심종목이 비어 있습니다"}
        >
          <p>
            {hasWatchlist
              ? "관심종목의 고래 · 프로그램 순매수가 들어오면 방향별로 묶어 보여 드립니다."
              : "관심종목에 종목을 담으면 고래와 프로그램 방향을 함께 비교할 수 있습니다."}
          </p>
        </EmptyState>
      ) : (
        <div className="phone-flow-groups-stack">
          {model.groups.map((group) => (
            <div key={group.id} className="phone-flow-group-block" data-group-section={group.id}>
              <h3 className="phone-flow-group-title" data-tone={group.tone}>
                {group.label}
              </h3>
              <ul className="phone-flow-pair-list">
                {group.items.map((item) => (
                  <li key={item.symbol}>
                    <button
                      type="button"
                      className="phone-flow-pair-row num"
                      data-group={group.id}
                      data-symbol={item.symbol}
                      onClick={() => onSelectSymbol(item.symbol)}
                    >
                      <span className="phone-flow-pair-name" data-symbol-name="">
                        {item.name}
                      </span>
                      <span className="phone-flow-pair-bars" aria-hidden="true">
                        <DirectionBar
                          value={item.whaleNetMillionWon}
                          maxAbs={model.maxAbsMillionWon}
                          width="100%"
                          className="phone-flow-pair-bar"
                        />
                        <DirectionBar
                          value={item.programNetMillionWon}
                          maxAbs={model.maxAbsMillionWon}
                          width="100%"
                          className="phone-flow-pair-bar"
                        />
                      </span>
                      <span className="phone-flow-pair-vals">
                        <span className="phone-flow-pair-line">
                          <span className="phone-flow-pair-tag">고래</span>
                          <span className="phone-flow-pair-num" data-tone={item.whaleDirection}>
                            {formatSignedPairEok(item.whaleNetEok)}
                          </span>
                        </span>
                        <span className="phone-flow-pair-line">
                          <span className="phone-flow-pair-tag">프로그램</span>
                          <span className="phone-flow-pair-num" data-tone={item.programDirection}>
                            {formatSignedPairEok(item.programNetEok)}
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
});
