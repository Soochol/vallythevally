import type { Market } from "../../api/generated/Market";
import type { MarketOverviewIndex } from "../../api/generated/MarketOverviewIndex";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewInvestorFlow } from "../../api/generated/MarketOverviewInvestorFlow";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { useMarketIndex, useMarketIndexBars } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { CardShell, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { barsOf, indexSparkOf } from "./indexBars";
import { exactSignedEok, formatEok, formatLevel, pointChangeOf, signedEok, signedPoints, signedRate, toneOf } from "./marketFormat";

const BLANK = "\u00a0";

const INVESTOR_SUBJECTS = [
  { id: "foreign", label: "외국인", key: "foreignEok" },
  { id: "institution", label: "기관", key: "institutionEok" },
  { id: "individual", label: "개인", key: "individualEok" },
] as const;

type InvestorStripState =
  | { kind: "ready"; flow: MarketOverviewInvestorFlow }
  | { kind: "waiting"; note: string | null }
  | { kind: "failed"; note: string };

function resolveInvestorStrip(
  investors: MarketOverviewIndexCard["investors"],
  phase: MarketOverviewPhase,
): InvestorStripState {
  if (phase === "preMarket") {
    return { kind: "waiting", note: "투자자 수급 09:00 개시 후 집계" };
  }
  if (investors === undefined) {
    return { kind: "waiting", note: null };
  }
  if (investors.status === "failed") {
    return { kind: "failed", note: "수급 일시 지연" };
  }
  if (investors.value !== null) {
    return { kind: "ready", flow: investors.value };
  }
  if (phase === "closed") {
    return { kind: "waiting", note: "휴장 · 수급 미수신" };
  }
  return { kind: "waiting", note: "수급 미수신" };
}

function InvestorStrip({
  investors,
  phase,
}: {
  investors: MarketOverviewIndexCard["investors"];
  phase: MarketOverviewPhase;
}) {
  const state = resolveInvestorStrip(investors, phase);
  return (
    <div className="mk-inv-strip" data-cell="investors" data-state={state.kind}>
      <div className="mk-inv-grid">
        {INVESTOR_SUBJECTS.map((subject) => {
          if (state.kind === "ready") {
            const value = Number(state.flow[subject.key]);
            return (
              <div key={subject.id} className="mk-inv-cell" data-subject={subject.id} title={`${subject.label} ${exactSignedEok(value)}`}>
                <span className="mk-inv-label">
                  <i className="mk-inv-dot" data-subject={subject.id} aria-hidden="true" />
                  {subject.label}
                </span>
                <span className="mk-inv-val mk-num" data-tone={value === 0 ? "flat" : undefined}>{signedEok(value)}</span>
              </div>
            );
          }
          return (
            <div key={subject.id} className="mk-inv-cell" data-subject={subject.id} title={`${subject.label} ${state.note ?? "수급 미수신"}`}>
              <span className="mk-inv-label">
                <i className="mk-inv-dot" data-subject={subject.id} aria-hidden="true" />
                {subject.label}
              </span>
              <span className="mk-inv-val mk-num" data-tone="muted">—</span>
            </div>
          );
        })}
      </div>
      {state.kind !== "ready" && state.note !== null && (
        <span className="mk-inv-note" data-state={state.kind}>
          {state.kind === "failed" && <i className="mk-inv-note-dot" aria-hidden="true" />}
          {state.note}
        </span>
      )}
    </div>
  );
}

function IndexSpark({ market, index, enabled }: { market: Market; index: MarketOverviewIndex; enabled: boolean }) {
  const bars = useMarketIndexBars(market, "1m", { enabled });
  const spark = indexSparkOf(barsOf(bars.data), index.level - pointChangeOf(index.level, index.changeRate));
  return (
    <svg className="mk-spark" data-tone={toneOf(index.changeRate)} data-drawn={spark !== null} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {spark !== null && (
        <>
          <line className="mk-spark-base" x1="0" x2="100" y1={spark.baseY} y2={spark.baseY} vectorEffect="non-scaling-stroke" />
          <polyline className="mk-spark-line" points={spark.points} vectorEffect="non-scaling-stroke" />
        </>
      )}
    </svg>
  );
}

function MarketTilePlaceholder() {
  return (
    <div className="mk-market-card mk-placeholder" aria-hidden="true">
      <div className="mk-market-top">
        <div className="mk-market-level">
          <span className="mk-market-name">{BLANK}</span>
          <strong className="mk-blank-big">{BLANK}</strong>
          <span className="mk-market-delta">{BLANK}</span>
        </div>
        <div className="mk-market-metrics">
          <div className="mk-metric">
            <span className="mk-metric-label">{BLANK}</span>
            <span className="mk-blank-mid">{BLANK}</span>
          </div>
        </div>
      </div>
      <svg className="mk-spark" aria-hidden="true" />
      <div className="mk-inv-strip">
        <div className="mk-inv-grid">
          {INVESTOR_SUBJECTS.map((subject) => (
            <div key={subject.id} className="mk-inv-cell">
              <span className="mk-inv-label">
                <i className="mk-inv-dot" />
                {BLANK}
              </span>
              <span className="mk-inv-val">{BLANK}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function MarketCommandTile({
  market,
  index,
  investors,
  phase,
  focused,
  onToggle,
  enabled,
}: {
  market: Market;
  index: MarketOverviewIndex;
  investors: MarketOverviewIndexCard["investors"];
  phase: MarketOverviewPhase;
  focused: boolean;
  onToggle: (market: Market) => void;
  enabled: boolean;
}) {
  const preMarketNxt = index.basis === "nxtPreMarket";
  const isPreMarket = phase === "preMarket";
  return (
    <button
      type="button"
      className="mk-market-card"
      data-market={market}
      data-focused={focused}
      aria-pressed={focused}
      onClick={() => onToggle(market)}
    >
      <div className="mk-market-top">
        <div className="mk-market-level" data-cell="level">
          <div className="mk-market-title-row">
            <span className="mk-market-name">{index.name}</span>
            {preMarketNxt && <span className="mk-premarket-tag">NXT 장전</span>}
            {focused && <span className="mk-focus-tag">집중 중</span>}
          </div>
          <strong className="mk-big mk-num" data-tone={toneOf(index.changeRate)}>{formatLevel(index.level)}</strong>
          <span className="mk-market-delta mk-num" data-tone={toneOf(index.changeRate)}>
            {signedPoints(pointChangeOf(index.level, index.changeRate))} ({signedRate(index.changeRate)})
          </span>
          {isPreMarket && <span className="mk-market-basis-note">전일 종가 · 공식 지수 09:00 개시</span>}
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
      </div>
      <IndexSpark market={market} index={index} enabled={enabled} />
      <InvestorStrip investors={investors} phase={phase} />
    </button>
  );
}

export function IndexCard({
  scope,
  onScopeChange,
  enabled,
}: {
  scope: MarketOverviewScope;
  onScopeChange: (next: MarketOverviewScope) => void;
  enabled: boolean;
}) {
  const on = useOverviewOn("index");
  const kospiQuery = useMarketIndex("kospi", { enabled: enabled && on });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: enabled && on });

  const toggleMarket = (market: Market) => {
    onScopeChange(scope === market ? "all" : market);
  };

  return (
    <CardShell
      title="지수"
      card="index"
      source={kospiQuery.data?.context.source ?? kosdaqQuery.data?.context.source}
    >
      {!on ? (
        <FeedUnavailable />
      ) : (
        <div className="mk-dual-grid">
          <div className="mk-dual-slot" data-market="kospi">
            <Loaded
              query={kospiQuery}
              label="코스피 지수"
              skeleton={{ shape: "line", minHeight: "var(--mk-skeleton-index-tile)", placeholder: <MarketTilePlaceholder /> }}
            >
              {(card) => (
                <PartView part={card.index} onRetry={() => void kospiQuery.refetch()}>
                  {(index) => (
                    <MarketCommandTile
                      market="kospi"
                      index={index}
                      investors={card.investors}
                      phase={card.context.phase}
                      focused={scope === "kospi"}
                      onToggle={toggleMarket}
                      enabled={enabled}
                    />
                  )}
                </PartView>
              )}
            </Loaded>
          </div>
          <div className="mk-dual-slot" data-market="kosdaq">
            <Loaded
              query={kosdaqQuery}
              label="코스닥 지수"
              skeleton={{ shape: "line", minHeight: "var(--mk-skeleton-index-tile)", placeholder: <MarketTilePlaceholder /> }}
            >
              {(card) => (
                <PartView part={card.index} onRetry={() => void kosdaqQuery.refetch()}>
                  {(index) => (
                    <MarketCommandTile
                      market="kosdaq"
                      index={index}
                      investors={card.investors}
                      phase={card.context.phase}
                      focused={scope === "kosdaq"}
                      onToggle={toggleMarket}
                      enabled={enabled}
                    />
                  )}
                </PartView>
              )}
            </Loaded>
          </div>
        </div>
      )}
    </CardShell>
  );
}
