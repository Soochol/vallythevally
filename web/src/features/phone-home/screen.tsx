import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { ImportantNoticeBanner } from "../community/ImportantNoticeBanner";
import { PopularCommunityCard } from "../community/PopularCommunityCard";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { PhoneHeaderPortal } from "../phone-shell/headerPortal";
import type { PhoneScreenProps } from "../phone-shell/registry";
import {
  EmptyState,
  MiniHeatmap,
  PhoneStockRow,
  Sparkline,
} from "../phone-ui";
import { HomeRankingPreview } from "./HomeRankingPreview";
import {
  formatIndexRate,
  formatLevel,
  pointChangeOf,
  SECTOR_RATE_RANGE,
  signedEok,
  signedPoints,
  signedRate,
} from "./model";
import {
  HOME_INDEX_SYMBOLS,
  type HomeIndexCardModel,
  type HomePrimaryIndexId,
  type HomeWatchPreviewRow,
} from "./types";
import { useHomeData } from "./useHomeData";
import "./phoneHome.css";

const SECTOR_MAP_HEIGHT = 132;

function IndexSwitcherButton({
  card,
  selected,
  onSelect,
}: {
  readonly card: HomeIndexCardModel;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const hasPointChange = card.level !== null && card.changeRate !== null;
  const pointText = hasPointChange
    ? signedPoints(pointChangeOf(card.level, card.changeRate))
    : null;

  return (
    <button
      type="button"
      className="ph-idx-btn"
      data-index-id={card.id}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="ph-idx-name">{card.name}</span>
      <strong className="ph-idx-level num">
        {card.level === null ? "—" : formatLevel(card.level)}
      </strong>
      <span className="ph-idx-change num" data-direction={card.direction}>
        {card.changeRate === null ? "—" : formatIndexRate(card.changeRate)}
        {pointText !== null ? ` ${pointText}` : ""}
      </span>
    </button>
  );
}

export default function PhoneHomeScreen({
  active,
  liveActive,
  scrollRef,
  onOpenStock,
  onOpenScreen,
  onOpenFlow,
}: PhoneScreenProps) {
  const navigate = useNavigate();
  const publicMode = usePublicMode();
  const [selectedIndex, setSelectedIndex] = useState<HomePrimaryIndexId>("kospi");
  const data = useHomeData({ active, liveActive, selectedIndex });

  const kospiCard = data.indices.find((card) => card.id === "kospi") ?? null;
  const kosdaqCard = data.indices.find((card) => card.id === "kosdaq") ?? null;
  const kospi200Card = data.indices.find((card) => card.id === "kospi200") ?? null;
  const vkospiCard = data.indices.find((card) => card.id === "vkospi") ?? null;

  const primaryCards: readonly HomeIndexCardModel[] = [
    ...(kospiCard ? [kospiCard] : []),
    ...(kosdaqCard ? [kosdaqCard] : []),
  ];
  const activeIndexCard =
    selectedIndex === "kosdaq" ? (kosdaqCard ?? kospiCard) : (kospiCard ?? kosdaqCard);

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
    const traded = row.quote?.source === "expected" ? tradedQuoteOf(quoteBook.get(row.symbol)) : row;
    onOpenStock(row.symbol, {
      context: {
        listSymbols: watchPreviewSymbols,
        previewName: row.name,
        previewPrice: traded?.price ?? undefined,
        previewChangeRate: traded?.changeRate ?? undefined,
      },
    });
  };

  const hasSecondaryIndices =
    (kospi200Card !== null && kospi200Card.level !== null)
    || (vkospiCard !== null && vkospiCard.level !== null);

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
        <ImportantNoticeBanner />

        <section className="ph-indices-sec" aria-label="주요 지수" data-home-card="indices">
          <div className="ph-idx-grid" role="group" aria-label="지수 선택">
            {primaryCards.map((card) => (
              <IndexSwitcherButton
                key={card.id}
                card={card}
                selected={selectedIndex === card.id}
                onSelect={() => setSelectedIndex(card.id === "kosdaq" ? "kosdaq" : "kospi")}
              />
            ))}
          </div>
        </section>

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
                data.watchlistLoading ? (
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
                    price={row.price}
                    changeRate={row.changeRate}
                    direction={row.direction}
                    expected={row.quote?.source === "expected"}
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

        <section
          className="ph-sec"
          aria-label={`${selectedIndex === "kosdaq" ? "코스닥" : "코스피"} 오늘`}
          data-home-card="flow"
        >
          <div className="ph-sec-header">
            <div className="ph-sec-header-main">
              <h2 className="ph-sec-title">
                {selectedIndex === "kosdaq" ? "코스닥" : "코스피"}
              </h2>
              <span className="ph-sec-sub">오늘</span>
            </div>
            <div className="ph-sec-header-meta">
              <DataAgeNote
                recordedAt={data.receivedAt}
                cadence="marketOverview"
                live={data.phase !== "closed"}
              />
              <button
                type="button"
                className="ph-sec-action"
                onClick={() => navigate("/market")}
              >
                시장 종합 ›
              </button>
            </div>
          </div>

          {activeIndexCard && (
            <button
              type="button"
              className="ph-index-chart-btn"
              data-testid="home-index-chart"
              aria-label={`${activeIndexCard.name} 차트 보기`}
              onClick={handleOpenSelectedIndex}
            >
              <Sparkline
                values={activeIndexCard.spark}
                prevClose={activeIndexCard.prevClose}
                direction={activeIndexCard.direction}
                width={366}
                height={104}
                filled
                className="ph-index-spark"
              />
            </button>
          )}

          <button
            type="button"
            className="ph-flow-grid"
            aria-label="시장 수급 보기"
            onClick={() => onOpenFlow()}
          >
            {data.subjects.map((row) => (
              <span
                key={row.subject}
                className="ph-flow-cell"
                data-subject-row={row.subject}
              >
                <span className="ph-flow-label">{row.label}</span>
                <span className="ph-flow-val num" data-direction={row.direction}>
                  {row.valueEok === null ? "—" : signedEok(row.valueEok)}
                </span>
              </span>
            ))}
          </button>

          {hasSecondaryIndices && (
            <div className="ph-secondary-indices num">
              {kospi200Card && kospi200Card.level !== null && (
                <span className="ph-secondary-item" data-index-id="kospi200">
                  <span>{kospi200Card.name}</span>
                  <span>{formatLevel(kospi200Card.level)}</span>
                  {kospi200Card.changeRate !== null && (
                    <span
                      className="ph-secondary-rate"
                      data-direction={kospi200Card.direction}
                    >
                      {signedRate(kospi200Card.changeRate)}
                    </span>
                  )}
                </span>
              )}
              {vkospiCard && vkospiCard.level !== null && (
                <span className="ph-secondary-item" data-index-id="vkospi">
                  <span>{vkospiCard.name}</span>
                  <span>{formatLevel(vkospiCard.level)}</span>
                  {vkospiCard.changeRate !== null && (
                    <span
                      className="ph-secondary-rate"
                      data-direction={vkospiCard.direction}
                    >
                      {signedRate(vkospiCard.changeRate)}
                    </span>
                  )}
                </span>
              )}
            </div>
          )}
        </section>

        <section className="ph-sec" aria-label="업종" data-home-card="sectors">
          <div className="ph-sec-header">
            <div className="ph-sec-header-main">
              <h2 className="ph-sec-title">업종</h2>
              <span className="ph-sec-sub">넓이는 거래대금</span>
            </div>
            <button
              type="button"
              className="ph-sec-action"
              onClick={() => navigate("/heatmap")}
            >
              모두 보기 ›
            </button>
          </div>

          <div className="ph-sector-map-box">
            {data.sectorTiles.length > 0 ? (
              <MiniHeatmap
                variant="grid"
                height={SECTOR_MAP_HEIGHT}
                maxAbsRate={SECTOR_RATE_RANGE}
                tiles={data.sectorTiles}
                label="업종 지도"
                onSelect={() => navigate("/heatmap")}
              />
            ) : (
              <div className="ph-sector-placeholder" role="status">
                {data.sectorsLoading ? "업종 지도를 불러오는 중입니다" : "표시할 업종이 없습니다"}
              </div>
            )}
          </div>
        </section>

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
