import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewIndex } from "../../api/generated/MarketOverviewIndex";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { useMarketIndex, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { CardShell, FeedUnavailable, Loaded, PartView, SnapshotBadge } from "./CardPart";
import { TodayFlowLines, useLineToggle, type LineToggle } from "./FlowCard";
import type { LevelBase } from "./FlowPlot";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { MARKET_LABEL } from "./derivedFormat";
import { formatEok, formatLevel, pointChangeOf, signedPoints, signedRate, toneOf } from "./marketFormat";
import { marketsOf } from "./marketUrlState";

const BLANK = "\u00a0";

const levelBaseOf = (index: MarketOverviewIndex): LevelBase => ({ close: index.level - pointChangeOf(index.level, index.changeRate), tone: toneOf(index.changeRate) });

function IndexHeadPlaceholder() {
  return (
    <div className="mk-index-summary" aria-hidden="true">
      <div className="mk-market-level">
        <div className="mk-market-title-row">
          <span className="mk-market-name">{BLANK}</span>
        </div>
        <strong className="mk-big">{BLANK}</strong>
        <span className="mk-market-delta">{BLANK}</span>
      </div>
      <div className="mk-market-metrics">
        <div className="mk-metric">
          <span className="mk-metric-label">{BLANK}</span>
          <span className="mk-mid">{BLANK}</span>
        </div>
      </div>
    </div>
  );
}

function IndexHead({
  market,
  index,
  phase,
  focused,
  snapshotDay,
  onFocus,
}: {
  market: Market;
  index: MarketOverviewIndex;
  phase: MarketOverviewPhase;
  focused: boolean;
  snapshotDay: KstDate | undefined;
  onFocus: (market: Market) => void;
}) {
  const preMarketNxt = index.basis === "nxtPreMarket";
  return (
    <button type="button" className="mk-index-summary" data-market={market} aria-pressed={focused} onClick={() => onFocus(market)}>
      <div className="mk-market-level" data-cell="level">
        <div className="mk-market-title-row">
          <span className="mk-market-name">{index.name}</span>
          {preMarketNxt && <span className="mk-premarket-tag">NXT 장전</span>}
          {focused && <span className="mk-focus-tag">집중 중</span>}
          <SnapshotBadge day={snapshotDay} />
        </div>
        <strong className="mk-big mk-num" data-tone={toneOf(index.changeRate)}>{formatLevel(index.level)}</strong>
        <span className="mk-market-delta mk-num" data-tone={toneOf(index.changeRate)}>
          {signedPoints(pointChangeOf(index.level, index.changeRate))} ({signedRate(index.changeRate)})
        </span>
        {phase === "preMarket" && <span className="mk-market-basis-note">전일 종가 · 공식 지수 09:00 개시</span>}
      </div>
      <div className="mk-market-metrics">
        <div className="mk-metric" data-cell="value">
          <span className="mk-metric-label">{preMarketNxt ? "거래대금 (NXT)" : "거래대금"}</span>
          <span className="mk-mid mk-num">{formatEok(index.tradeValueEok)}</span>
        </div>
        {market === "kospi" && index.volatility !== null && index.volatility !== undefined && (
          <div className="mk-metric" data-cell="vkospi">
            <span className="mk-metric-label">VKOSPI</span>
            <span className="mk-mid mk-num">{formatLevel(index.volatility.level)}</span>
            <span className="mk-metric-sub mk-num" data-tone={toneOf(index.volatility.changeRate)}>
              {signedRate(index.volatility.changeRate)}
            </span>
          </div>
        )}
      </div>
    </button>
  );
}

function PulseMarket({
  market,
  focused,
  onFocus,
  enabled,
  indexOn,
  flowOn,
  ...toggle
}: {
  market: Market;
  focused: boolean;
  onFocus: (market: Market) => void;
  enabled: boolean;
  indexOn: boolean;
  flowOn: boolean;
} & LineToggle) {
  const indexQuery = useMarketIndex(market, { enabled: enabled && indexOn });
  const snapshotDay = useMarketIntraday(market, { enabled: enabled && flowOn }).data?.snapshotDay;
  const indexPart = indexQuery.data?.index;
  const levelBase = indexPart?.status === "ok" ? levelBaseOf(indexPart.value) : undefined;
  const indexHeadUnavailable = !indexOn || (indexQuery.isError && indexQuery.data === undefined) || indexPart?.status === "failed";
  const showFlowHeadBadge = flowOn && snapshotDay !== undefined && indexHeadUnavailable;
  return (
    <>
      {indexOn && (
        <Loaded query={indexQuery} label={`${MARKET_LABEL[market]} 지수`} skeleton={{ shape: "line", minHeight: "auto", placeholder: <IndexHeadPlaceholder /> }}>
          {(card) => (
            <PartView part={card.index} onRetry={() => void indexQuery.refetch()}>
              {(index) => <IndexHead market={market} index={index} phase={card.context.phase} focused={focused} snapshotDay={snapshotDay} onFocus={onFocus} />}
            </PartView>
          )}
        </Loaded>
      )}
      {showFlowHeadBadge && (
        <MarketHead market={market}>
          <SnapshotBadge day={snapshotDay} />
        </MarketHead>
      )}
      <div className="mk-pulse-flow">{flowOn ? <TodayFlowLines market={market} enabled={enabled} levelBase={levelBase} {...toggle} /> : <FeedUnavailable />}</div>
    </>
  );
}

export function PulseCard({ scope, onScopeChange, enabled }: { scope: MarketOverviewScope; onScopeChange: (next: MarketOverviewScope) => void; enabled: boolean }) {
  const indexOn = useOverviewOn("index");
  const flowOn = useOverviewOn("intradayFlow");
  const toggle = useLineToggle();
  const [firstMarket] = marketsOf(scope);
  const indexSource = useMarketIndex(firstMarket, { enabled: enabled && indexOn }).data?.context.source;
  const flowSource = useMarketIntraday(firstMarket, { enabled: enabled && flowOn }).data?.context.source;
  const onFocus = (market: Market) => onScopeChange(scope === market ? "all" : market);

  return (
    <CardShell title="지수 · 누적 순매수" card="pulse" source={indexSource ?? flowSource}>
      {!indexOn && !flowOn ? (
        <FeedUnavailable />
      ) : (
        <MarketColumns scope={scope}>
          {(market) => <PulseMarket market={market} focused={scope === market} onFocus={onFocus} enabled={enabled} indexOn={indexOn} flowOn={flowOn} {...toggle} />}
        </MarketColumns>
      )}
    </CardShell>
  );
}
