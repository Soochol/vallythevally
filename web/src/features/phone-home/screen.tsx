import { useNavigate } from "react-router";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import type { PhoneScreenProps } from "../phone-shell/registry";
import {
  ConsensusDots,
  DirectionBar,
  EmptyState,
  MiniHeatmap,
  Sparkline,
  type PhoneDirection,
} from "../phone-ui";
import {
  formatLevel,
  formatOptionalCount,
  SECTOR_RATE_RANGE,
  signedEok,
  signedRate,
} from "./model";
import { HOME_INDEX_SYMBOLS, type HomeIndexCardModel } from "./types";
import { useHomeData } from "./useHomeData";
import "./phoneHome.css";

const DIRECTION_MARK: Readonly<Record<PhoneDirection, string>> = {
  up: "▲",
  down: "▼",
  flat: "",
};

const SECTOR_MAP_HEIGHT = 104;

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
  const signed = signedRate(rate);
  const magnitude = signed.replace(/^[+−]/, "");
  const mark = DIRECTION_MARK[direction];
  return (
    <span className="ph-rate-chip num" data-direction={direction}>
      <span aria-hidden="true">
        {mark ? `${mark} ` : ""}
        {magnitude}
      </span>
      <span className="sr-only">{signed}</span>
    </span>
  );
}

function IndexCardBody({ card }: { readonly card: HomeIndexCardModel }) {
  return (
    <>
      <span className="ph-idx-name">{card.name}</span>
      <strong className="ph-idx-level num" data-direction={card.direction}>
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
  onOpenTab,
  onOpenSearch,
}: PhoneScreenProps) {
  const navigate = useNavigate();
  const data = useHomeData({ active, liveActive });

  const maxAbsFlow = Math.max(
    1,
    ...data.subjects.map((row) => Math.abs(row.valueEok ?? 0)),
  );
  const moverSymbols = data.movers.map((item) => item.symbol);

  return (
    <div
      className="phone-shell-screen ph-home"
      data-phone-home-subs={data.liveSubscriptionCount}
      data-phone-home-rows={data.renderedRowCount}
      data-phone-home-hydrated={data.fromCache ? "cache" : "live"}
    >
      <PhoneShellHeader
        title="홈"
        onOpenSearch={onOpenSearch}
        actions={
          <span
            className="ph-status-pill"
            data-kind={data.connectionBadge.kind}
            data-testid="home-connection-badge"
          >
            <span className="ph-status-dot" aria-hidden="true" />
            <span>{data.connectionBadge.label}</span>
          </span>
        }
      />

      <div ref={scrollRef} className="phone-shell-scroll ph-home-scroll">
        <section className="ph-idx-strip" aria-label="주요 지수" data-home-card="indices">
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
        </section>

        <section className="ph-card" aria-label="시장 폭" data-home-card="breadth">
          <div className="ph-card-head">
            <div className="ph-card-head-main">
              <h2 className="ph-card-title">시장 폭</h2>
              <span className="ph-card-sub">코스피</span>
            </div>
            <div className="ph-card-head-meta">
              <DataAgeNote
                recordedAt={data.breadth.receivedAt}
                cadence="marketOverview"
                live={data.breadth.phase !== "closed"}
              />
            </div>
          </div>

          <div className="ph-breadth-body">
            <div
              className="ph-breadth-bar"
              role="img"
              aria-label={`상승 ${formatOptionalCount(data.breadth.rising)} 보합 ${formatOptionalCount(data.breadth.flat)} 하락 ${formatOptionalCount(data.breadth.falling)}`}
            >
              {data.breadth.shares !== null && (
                <>
                  <span
                    className="ph-breadth-seg"
                    data-side="up"
                    style={{ width: `${data.breadth.shares.up}%` }}
                  />
                  <span
                    className="ph-breadth-seg"
                    data-side="flat"
                    style={{ width: `${data.breadth.shares.flat}%` }}
                  />
                  <span
                    className="ph-breadth-seg"
                    data-side="down"
                    style={{ width: `${data.breadth.shares.down}%` }}
                  />
                </>
              )}
            </div>

            <div className="ph-breadth-counts">
              <div className="ph-breadth-stat">
                <span className="ph-breadth-val num" data-direction="up">
                  ▲ {formatOptionalCount(data.breadth.rising)}
                </span>
                <span className="ph-breadth-lbl">상승</span>
              </div>
              <div className="ph-breadth-stat">
                <span className="ph-breadth-val num" data-direction="flat">
                  {formatOptionalCount(data.breadth.flat)}
                </span>
                <span className="ph-breadth-lbl">보합</span>
              </div>
              <div className="ph-breadth-stat">
                <span className="ph-breadth-val num" data-direction="down">
                  ▼ {formatOptionalCount(data.breadth.falling)}
                </span>
                <span className="ph-breadth-lbl">하락</span>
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
              onClick={() => onOpenTab("watch")}
            >
              전체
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
                  action="관심 탭 열기"
                  onAction={() => onOpenTab("watch")}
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
              히트맵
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
      </div>
    </div>
  );
}
