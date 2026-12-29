import { SlidingPlate } from "../overlay/PagePlate";
import { isExpectedQuote } from "../../lib/expectedQuote";
import { useCallback, useState } from "react";
import { usePublicMode } from "../../api/serverMode";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { PhoneImportantNoticeBanner } from "../community/PhoneImportantNoticeBanner";
import { PopularCommunityCard } from "../community/PopularCommunityCard";
import { PhoneHeaderPortal } from "../phone-shell/headerPortal";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { EmptyState, PhoneStockRow } from "../phone-ui";
import { useOverviewOn } from "../status/marketFeed";
import { useWatchlistUnread, WatchlistUnread } from "../watch/WatchlistUnread";
import { HomeRankingPreview } from "./HomeRankingPreview";
import { formatIndexRate, formatLevel } from "./model";
import { PhoneRiver } from "./PhoneRiver";
import {
  HOME_INDEX_SYMBOLS,
  type HomePrimaryIndexId,
  type HomeWatchPreviewRow,
} from "./types";
import { useHomeData } from "./useHomeData";
import "./phoneHome.css";

export default function PhoneHomeScreen({
  active,
  liveActive,
  scrollRef,
  onOpenStock,
  onOpenScreen,
  onOpenFlow,
}: PhoneScreenProps) {
  const publicMode = usePublicMode();
  const [selectedIndex, setSelectedIndex] = useState<HomePrimaryIndexId>("kospi");
  const data = useHomeData({ active, liveActive });
  const watchlistUnread = useWatchlistUnread();

  const kospiCard = data.indices.find((card) => card.id === "kospi") ?? null;
  const kosdaqCard = data.indices.find((card) => card.id === "kosdaq") ?? null;

  const activeIndexCard =
    selectedIndex === "kosdaq" ? (kosdaqCard ?? kospiCard) : (kospiCard ?? kosdaqCard);

  const marketName = selectedIndex === "kosdaq" ? "코스닥" : "코스피";
  const riverOn = useOverviewOn("sectors") && active && liveActive;

  const watchPreviewSymbols = data.watchPreview.map((row) => row.symbol);
  const openRank = useCallback(() => onOpenScreen("rank"), [onOpenScreen]);

  const handleOpenSelectedIndex = useCallback(() => {
    const symbol = activeIndexCard?.symbol;
    if (!symbol) return;
    onOpenStock(symbol, {
      context: {
        listSymbols: HOME_INDEX_SYMBOLS,
        previewName: activeIndexCard.name,
        ...(activeIndexCard.level !== null ? { previewPrice: activeIndexCard.level } : {}),
        ...(activeIndexCard.changeRate !== null
          ? { previewChangeRate: activeIndexCard.changeRate }
          : {}),
      },
    });
  }, [activeIndexCard, onOpenStock]);

  const openWatchRow = (row: HomeWatchPreviewRow) => {
    const traded = isExpectedQuote(row.quote) ? tradedQuoteOf(quoteBook.get(row.symbol)) : row;
    onOpenStock(row.symbol, {
      context: {
        listSymbols: watchPreviewSymbols,
        previewName: row.name,
        previewPrice: traded?.price ?? undefined,
        previewChangeRate: traded?.changeRate ?? undefined,
      },
    });
  };

  return (
    <div
      className="phone-shell-screen ph-home"
      data-phone-home-subs={data.liveSubscriptionCount}
      data-phone-home-rows={data.renderedRowCount}
      data-phone-home-hydrated={data.fromCache ? "cache" : "live"}
      data-home-selected-index={selectedIndex}
    >
      <PhoneHeaderPortal
        owner="home"
        active={active}
        statusSlot={
          <span
            className="ph-header-status"
            data-kind={data.connectionBadge.kind}
            data-testid="home-connection-badge"
          >
            <span className="ph-status-dot" aria-hidden="true" />
            <span>{data.connectionBadge.label}</span>
          </span>
        }
      />

      <div ref={scrollRef} className="phone-shell-scroll ph-home-scroll">
        <PhoneImportantNoticeBanner />

        <div className="ph-market-row">
          <div className="ph-market-tabs" role="group" aria-label="지수 선택">
            <SlidingPlate soft />
            {([["kospi", "코스피"], ["kosdaq", "코스닥"]] as const).map(([id, name]) => (
              <button key={id} type="button" className="ph-market-tab" data-index-id={id} aria-pressed={selectedIndex === id} onClick={() => setSelectedIndex(id)}>
                {name}
              </button>
            ))}
          </div>
          <button type="button" className="ph-market-level num" data-testid="home-index-chart" aria-label={`${marketName} 차트 보기`} onClick={handleOpenSelectedIndex}>
            <strong>{activeIndexCard === null || activeIndexCard.level === null ? "—" : formatLevel(activeIndexCard.level)}</strong>
            <span data-direction={activeIndexCard?.direction}>
              {activeIndexCard === null || activeIndexCard.changeRate === null ? "—" : formatIndexRate(activeIndexCard.changeRate)}
            </span>
          </button>
        </div>

        <PhoneRiver market={selectedIndex} marketName={marketName} enabled={riverOn} live={active && liveActive} onOpenFlow={() => onOpenFlow()} />

        {data.showWatchCard && (
          <section className="ph-sec ph-watch-sec" aria-label="내 관심" data-home-card="watch">
            <div className="ph-sec-header">
              <div className="ph-sec-header-main">
                <h2 className="ph-sec-title">내 관심</h2>
                <span className="ph-sec-sub">{data.watchListName}</span>
              </div>
              <button
                type="button"
                className="ph-sec-action"
                aria-label="내 관심 모두 보기"
                onClick={() => onOpenScreen("watch")}
              >
                {data.watchListCount > 0 ? `${data.watchListCount}종목 ›` : "모두 보기 ›"}
              </button>
            </div>

            <div className="ph-watch-body">
              {data.watchPreview.length === 0 ? (
                watchlistUnread ? (
                  <WatchlistUnread />
                ) : data.watchlistLoading ? (
                  <EmptyState kind="waiting" title="관심종목을 불러오는 중입니다" />
                ) : (
                  <EmptyState
                    kind="none"
                    title="관심종목이 비어 있습니다"
                    action="관심종목 열기"
                    onAction={() => onOpenScreen("watch")}
                  />
                )
              ) : (
                data.watchPreview.map((row) => (
                  <PhoneStockRow
                    key={row.symbol}
                    code={row.symbol}
                    name={row.name}
                    kind={row.kind}
                    tradedMillionWon={row.tradedMillionWon}
                    signalText={row.signalText}
                    quote={row.quote}
                    saved={row}
                    direction={row.direction}
                    data-row=""
                    data-watch-symbol={row.symbol}
                    data-cross-confirmed={row.crossConfirmed ? "true" : undefined}
                    onClick={() => openWatchRow(row)}
                  />
                ))
              )}
            </div>
          </section>
        )}

        <HomeRankingPreview
          active={active}
          liveActive={liveActive}
          onOpenStock={onOpenStock}
          onOpenRank={openRank}
        />

        <PopularCommunityCard enabled={publicMode && liveActive} className="ph-community" />
      </div>
    </div>
  );
}
