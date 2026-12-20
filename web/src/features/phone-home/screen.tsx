import { useMemo } from "react";
import { useNavigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { ImportantNoticeBanner } from "../community/ImportantNoticeBanner";
import { PopularCommunityCard } from "../community/PopularCommunityCard";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { ExploreRankingCard } from "../phone-explore/ExploreRankingCard";
import type { PhoneScreenProps } from "../phone-shell/registry";
import {
  ConsensusDots,
  DirectionBar,
  EmptyState,
  MiniHeatmap,
  type PhoneDirection,
  RateBadge,
  Sparkline,
} from "../phone-ui";
import {
  formatLevel,
  SECTOR_RATE_RANGE,
  signedEok,
  signedRate,
} from "./model";
import { HOME_INDEX_SYMBOLS, type HomeIndexCardModel } from "./types";
import { useHomeData } from "./useHomeData";
import "./phoneHome.css";

const SECTOR_MAP_HEIGHT = 104;
const HOME_RANKING_PREVIEW_LIMIT = 5;
const NOOP = () => {};

function RatePill({
  rate,
  direction,
}: {
  readonly rate: number | null;
  readonly direction: PhoneDirection;
}) {
  if (rate === null) {
    return (
      <span className="ph-rate-chip num" data-direction="flat">
        —
      </span>
    );
  }
  return (
    <RateBadge direction={direction} className="ph-rate-chip num">
      {signedRate(rate)}
    </RateBadge>
  );
}

function IndexCardBody({ card }: { readonly card: HomeIndexCardModel }) {
  return (
    <>
      <span className="ph-idx-name">{card.name}</span>
      <strong className="ph-idx-level num">
        {card.level === null ? "—" : formatLevel(card.level)}
      </strong>
      <div className="ph-idx-foot">
        <RatePill rate={card.changeRate} direction={card.direction} />
        <Sparkline
          values={card.spark}
          prevClose={card.prevClose}
          direction={card.direction}
          width={52}
          height={20}
          filled
        />
      </div>
    </>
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
  const data = useHomeData({ active, liveActive });

  const maxAbsFlow = Math.max(
    1,
    ...data.subjects.map((row) => Math.abs(row.valueEok ?? 0)),
  );
  const watchPreviewSymbols = data.watchPreview.map((row) => row.symbol);
  const moverSymbols = data.movers.map((item) => item.symbol);
  const rankingMoreAction = useMemo(
    () => ({ label: "모두 보기 ›", onClick: () => onOpenScreen("explore") }),
    [onOpenScreen],
  );

  return (
    <div
      className="phone-shell-screen ph-home"
      data-phone-home-subs={data.liveSubscriptionCount}
      data-phone-home-rows={data.renderedRowCount}
      data-phone-home-hydrated={data.fromCache ? "cache" : "live"}
    >
      <div ref={scrollRef} className="phone-shell-scroll ph-home-scroll">
        <ImportantNoticeBanner />
        {data.showWatchCard && (
          <section className="ph-card" aria-label="내 관심" data-home-card="watch">
            <div className="ph-card-head">
              <div className="ph-card-head-main">
                <h2 className="ph-card-title">내 관심</h2>
                <span className="ph-card-sub">{data.watchListName}</span>
              </div>
              <button
                type="button"
                className="ph-card-action"
                onClick={() => onOpenScreen("watch")}
              >
                모두 보기 ›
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
                  <button
                    key={row.symbol}
                    type="button"
                    className="ph-watch-row"
                    data-row=""
                    data-watch-symbol={row.symbol}
                    onClick={() =>
                      onOpenStock(row.symbol, {
                        context: {
                          listSymbols: watchPreviewSymbols,
                          previewName: row.name,
                          ...(row.price !== null ? { previewPrice: row.price } : {}),
                          ...(row.changeRate !== null ? { previewChangeRate: row.changeRate } : {}),
                        },
                      })
                    }
                  >
                    <span className="ph-watch-main">
                      <strong className="ph-watch-name" data-symbol-name="">
                        {row.name}
                      </strong>
                      <span className="ph-watch-code num">{row.symbol}</span>
                    </span>
                    <span className="ph-watch-quote">
                      <span className="ph-watch-price num">
                        {row.price === null ? "—" : formatPrice(row.price, isIndexCode(row.symbol))}
                      </span>
                      <RatePill rate={row.changeRate} direction={row.direction} />
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>
        )}

        <section className="ph-card" aria-label="시장 요약" data-home-card="indices">
          <div className="ph-card-head">
            <div className="ph-card-head-main">
              <h2 className="ph-card-title">시장 요약</h2>
              <span
                className="ph-status-pill"
                data-kind={data.connectionBadge.kind}
                data-testid="home-connection-badge"
              >
                <span className="ph-status-dot" aria-hidden="true" />
                <span>{data.connectionBadge.label}</span>
              </span>
            </div>
            <button
              type="button"
              className="ph-card-action"
              onClick={() => navigate("/market")}
            >
              모두 보기 ›
            </button>
          </div>

          <div className="ph-idx-strip" role="group" aria-label="주요 지수">
            {data.indices.map((card) => {
              const symbol = card.symbol;
              if (symbol === null) {
                return (
                  <div
                    key={card.id}
                    role="group"
                    aria-label={card.name}
                    className="ph-idx-card ph-idx-card-static"
                    data-index-id={card.id}
                  >
                    <IndexCardBody card={card} />
                  </div>
                );
              }
              return (
                <button
                  key={card.id}
                  type="button"
                  className="ph-idx-card"
                  data-index-id={card.id}
                  onClick={() =>
                    onOpenStock(symbol, {
                      context: {
                        listSymbols: HOME_INDEX_SYMBOLS,
                        previewName: card.name,
                        ...(card.level !== null ? { previewPrice: card.level } : {}),
                        ...(card.changeRate !== null ? { previewChangeRate: card.changeRate } : {}),
                      },
                    })
                  }
                >
                  <IndexCardBody card={card} />
                </button>
              );
            })}
          </div>
        </section>

        <section className="ph-card" aria-label="주체별 순매수" data-home-card="flow">
          <div className="ph-card-head">
            <div className="ph-card-head-main">
              <h2 className="ph-card-title">주체별 순매수</h2>
              <span className="ph-card-sub">코스피</span>
            </div>
            <div className="ph-card-head-meta">
              <DataAgeNote
                recordedAt={data.receivedAt}
                cadence="marketOverview"
                live={data.phase !== "closed"}
              />
              <button
                type="button"
                className="ph-card-action"
                onClick={() => onOpenFlow()}
              >
                모두 보기 ›
              </button>
            </div>
          </div>

          <ul className="ph-flow-list" aria-label="주체별 순매수">
            {data.subjects.map((row) => (
              <li
                key={row.subject}
                className="ph-flow-row"
                data-subject-row={row.subject}
              >
                <span className="ph-flow-who">
                  <span
                    className="ph-swatch"
                    data-subject={row.subject}
                    aria-hidden="true"
                  />
                  <span>{row.label}</span>
                </span>
                <span className="ph-flow-track">
                  <DirectionBar
                    value={row.valueEok ?? 0}
                    maxAbs={maxAbsFlow}
                    width="100%"
                    label={`${row.label} ${row.valueEok === null ? "자료 없음" : signedEok(row.valueEok)}`}
                  />
                </span>
                <span className="ph-flow-val num" data-direction={row.direction}>
                  {row.valueEok === null ? "—" : signedEok(row.valueEok)}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="ph-card" aria-label="업종 지도" data-home-card="sectors">
          <div className="ph-card-head">
            <div className="ph-card-head-main">
              <h2 className="ph-card-title">업종 지도</h2>
              <span className="ph-card-sub">등락률 · 넓이 거래대금</span>
            </div>
            <button
              type="button"
              className="ph-card-action"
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

        <section
          className="ph-card"
          aria-label="내 종목에서 달라진 것"
          data-home-card="movers"
        >
          <div className="ph-card-head">
            <div className="ph-card-head-main">
              <h2 className="ph-card-title">내 종목에서 달라진 것</h2>
              <span className="ph-card-sub">변화 큰 순 · 3종목</span>
            </div>
            <button
              type="button"
              className="ph-card-action"
              onClick={() => onOpenScreen("watch")}
            >
              모두 보기 ›
            </button>
          </div>

          <div className="ph-movers-body">
            {data.movers.length === 0 ? (
              data.watchlistLoading ? (
                <EmptyState kind="waiting" title="관심종목을 불러오는 중입니다" />
              ) : (
                <EmptyState
                  kind="none"
                  title="관심종목이 비어 있습니다"
                  action="관심종목 열기"
                  onAction={() => onOpenScreen("watch")}
                >
                  관심종목을 담으면 수급 변화가 큰 3종목을 모아 보여 드립니다.
                </EmptyState>
              )
            ) : (
              data.movers.map((mover) => (
                <button
                  key={mover.symbol}
                  type="button"
                  className="ph-mover-row"
                  data-row=""
                  data-mover-symbol={mover.symbol}
                  data-cross-confirmed={mover.crossConfirmed ? "true" : "false"}
                  onClick={() =>
                    onOpenStock(mover.symbol, {
                      context: {
                        listSymbols: moverSymbols,
                        previewName: mover.name,
                        ...(mover.price !== null ? { previewPrice: mover.price } : {}),
                        ...(mover.changeRate !== null ? { previewChangeRate: mover.changeRate } : {}),
                      },
                    })
                  }
                >
                  <span className="ph-mover-top">
                    <strong className="ph-mover-name" data-symbol-name="">
                      {mover.name}
                    </strong>
                    <RatePill rate={mover.changeRate} direction={mover.direction} />
                    <span className="ph-mover-spacer" aria-hidden="true" />
                    <ConsensusDots axes={mover.axes} />
                  </span>
                  <span className="ph-mover-meta">
                    <span className="ph-mover-evidence">{mover.evidenceText}</span>
                    <span className="ph-mover-consensus" data-cost={mover.costTier}>
                      {mover.consensusSummary}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </section>

        <ExploreRankingCard
          slice="tradeAmount"
          onSliceChange={NOOP}
          expanded={false}
          onToggleExpanded={NOOP}
          onOpenStock={onOpenStock}
          previewLimit={HOME_RANKING_PREVIEW_LIMIT}
          leaseLiveQuotes={false}
          showControls={false}
          moreAction={rankingMoreAction}
          cardId={null}
          homeCard="ranking"
        />

        <PopularCommunityCard enabled={publicMode && liveActive} />
      </div>
    </div>
  );
}
