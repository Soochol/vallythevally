import { useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewBreadth } from "../../api/generated/MarketOverviewBreadth";
import type { MarketOverviewIndex } from "../../api/generated/MarketOverviewIndex";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewInvestorFlow } from "../../api/generated/MarketOverviewInvestorFlow";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { useMarketIndex } from "../../api/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { CardShell, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { breadthShares, formatOptionalCount } from "./breadth";
import { diagnoseMarket, type HealthAxis, type MarketDiagnosisTone } from "./marketDiagnosis";
import { exactSignedEok, formatEok, formatLevel, pointChangeOf, signedEok, signedPoints, signedRate, toneOf } from "./marketFormat";

function BreadthBar({ breadth }: { breadth: MarketOverviewBreadth }) {
  const shares = breadthShares(breadth);
  const label = `상승 ${formatOptionalCount(breadth.rising)} 보합 ${formatOptionalCount(breadth.flat)} 하락 ${formatOptionalCount(breadth.falling)}`;
  return (
    <div className="mk-breadth" role="img" aria-label={label}>
      {shares !== null && (
        <div className="mk-breadth-bar">
          <i data-side="up" style={{ width: `${shares.up}%` }} />
          <i data-side="flat" style={{ width: `${shares.flat}%` }} />
          <i data-side="down" style={{ width: `${shares.down}%` }} />
        </div>
      )}
      <div className="mk-breadth-count">
        <span data-tone="up">상승 {formatOptionalCount(breadth.rising)}</span>
        <span>보합 {formatOptionalCount(breadth.flat)}</span>
        <span data-tone="down">하락 {formatOptionalCount(breadth.falling)}</span>
      </div>
    </div>
  );
}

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
  if (investors === undefined) {
    return { kind: "waiting", note: null };
  }
  if (investors.status === "failed") {
    return { kind: "failed", note: "수급 일시 지연" };
  }
  if (investors.value !== null) {
    return { kind: "ready", flow: investors.value };
  }
  if (phase === "preMarket") {
    return { kind: "waiting", note: "투자자 수급 09:00 개시 후 집계" };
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
                <span className="mk-inv-val mk-num" data-tone={toneOf(value)}>{signedEok(value)}</span>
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
          <div className="mk-metric">
            <span className="mk-metric-label">{BLANK}</span>
            <span className="mk-metric-val">{BLANK}</span>
          </div>
        </div>
      </div>
      <div className="mk-market-breadth">
        <div className="mk-breadth">
          <div className="mk-breadth-bar" />
          <div className="mk-breadth-count"><span>{BLANK}</span></div>
        </div>
      </div>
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

const RADAR_W = 260;
const RADAR_H = 226;
const RADAR_CX = 130;
const RADAR_CY = 112;
const RADAR_RADIUS = 74;
const RADAR_RINGS = [
  { ratio: 1, kind: "outer" },
  { ratio: 0.75, kind: "mid" },
  { ratio: 0.5, kind: "inner" },
  { ratio: 0.25, kind: "mid" },
] as const;

const VERTEX_LABEL_OFFSETS = [
  { dx: 0, dy: -16, anchor: "middle" },
  { dx: 12, dy: -2, anchor: "start" },
  { dx: 10, dy: 14, anchor: "start" },
  { dx: -10, dy: 14, anchor: "end" },
  { dx: -12, dy: -2, anchor: "end" },
] as const;

function radarPoint(index: number, total: number, ratio: number): [number, number] {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
  return [
    RADAR_CX + Math.cos(angle) * RADAR_RADIUS * ratio,
    RADAR_CY + Math.sin(angle) * RADAR_RADIUS * ratio,
  ];
}

function polygonPoints(values: readonly number[]): string {
  return values
    .map((value, index) => {
      const [x, y] = radarPoint(index, values.length, value);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function HealthRadar({
  axes,
  overallScore,
  tone,
  activeAxis,
  onHoverAxis,
}: {
  axes: readonly HealthAxis[];
  overallScore: number;
  tone: MarketDiagnosisTone;
  activeAxis: HealthAxis["id"] | null;
  onHoverAxis: (id: HealthAxis["id"] | null) => void;
}) {
  const summaryLabel = axes.map((axis) => `${axis.label} ${axis.score}점`).join(", ");
  return (
    <div className="mk-radar-stage">
      <svg
        className="mk-radar-svg"
        viewBox={`0 0 ${RADAR_W} ${RADAR_H}`}
        role="img"
        aria-label={`시장 체력 5축 요약 종합 ${overallScore}점 (${summaryLabel})`}
      >
        {RADAR_RINGS.map((ring) => (
          <polygon
            key={ring.ratio}
            className="mk-radar-ring"
            data-ring={ring.kind}
            points={polygonPoints(axes.map(() => ring.ratio))}
          />
        ))}
        {axes.map((axis, index) => {
          const [x, y] = radarPoint(index, axes.length, 1);
          return (
            <line
              key={axis.id}
              className="mk-radar-axis"
              data-active={activeAxis === axis.id ? "true" : "false"}
              x1={RADAR_CX}
              y1={RADAR_CY}
              x2={x}
              y2={y}
            />
          );
        })}
        <text className="mk-radar-tick" x={RADAR_CX + 8} y={RADAR_CY - RADAR_RADIUS * 0.5 - 3}>50</text>
        <text className="mk-radar-tick" x={RADAR_CX + 8} y={RADAR_CY - RADAR_RADIUS + 9}>100</text>
        <polygon
          className="mk-radar-shape"
          data-tone={tone}
          points={polygonPoints(axes.map((axis) => axis.score / 100))}
        />
        {axes.map((axis, index) => {
          const [px, py] = radarPoint(index, axes.length, axis.score / 100);
          const isActive = activeAxis === axis.id;
          return (
            <circle
              key={`dot-${axis.id}`}
              className="mk-radar-dot"
              data-tone={tone}
              data-active={isActive ? "true" : "false"}
              cx={px}
              cy={py}
              r={isActive ? 5.5 : 4}
              onMouseEnter={() => onHoverAxis(axis.id)}
              onMouseLeave={() => onHoverAxis(null)}
            />
          );
        })}
        {axes.map((axis, index) => {
          const [vx, vy] = radarPoint(index, axes.length, 1);
          const offset = VERTEX_LABEL_OFFSETS[index] ?? VERTEX_LABEL_OFFSETS[0];
          const lx = vx + offset.dx;
          const ly = vy + offset.dy;
          const isActive = activeAxis === axis.id;
          return (
            <g
              key={`lbl-${axis.id}`}
              className="mk-radar-vertex"
              data-active={isActive ? "true" : "false"}
              onMouseEnter={() => onHoverAxis(axis.id)}
              onMouseLeave={() => onHoverAxis(null)}
            >
              <text className="mk-radar-vlabel" x={lx} y={ly} textAnchor={offset.anchor}>
                {axis.label}
              </text>
              <text className="mk-radar-vscore mk-num" data-tone={tone} x={lx} y={ly + 13} textAnchor={offset.anchor}>
                {axis.score}
              </text>
            </g>
          );
        })}
      </svg>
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
}: {
  market: Market;
  index: MarketOverviewIndex;
  investors: MarketOverviewIndexCard["investors"];
  phase: MarketOverviewPhase;
  focused: boolean;
  onToggle: (market: Market) => void;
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
          <div className="mk-metric" data-cell="limit">
            <span className="mk-metric-label">상한·하한</span>
            <span className="mk-metric-val mk-num">
              상한 <em data-tone="up">{formatOptionalCount(index.breadth.upperLimit)}</em> · 하한 <em data-tone="down">{formatOptionalCount(index.breadth.lowerLimit)}</em>
            </span>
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
      <div className="mk-market-breadth" data-cell="breadth">
        <BreadthBar breadth={index.breadth} />
      </div>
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
  const [activeAxis, setActiveAxis] = useState<HealthAxis["id"] | null>(null);

  const kospiIndex = kospiQuery.data?.index.status === "ok" ? kospiQuery.data.index.value : null;
  const kosdaqIndex = kosdaqQuery.data?.index.status === "ok" ? kosdaqQuery.data.index.value : null;
  const loadedPhases = [kospiQuery.data?.context.phase, kosdaqQuery.data?.context.phase].filter(
    (phase): phase is MarketOverviewPhase => phase !== undefined,
  );
  const isPreMarket = loadedPhases.length > 0 && loadedPhases.every((phase) => phase === "preMarket");
  const diagnosis = isPreMarket ? null : diagnoseMarket(kospiIndex, kosdaqIndex);

  const toggleMarket = (market: Market) => {
    onScopeChange(scope === market ? "all" : market);
  };

  return (
    <CardShell
      title="지수·폭"
      card="index"
      hint="지수 타일을 누르면 그 시장으로 좁히고, 다시 누르면 전체로 돌아갑니다"
      source={kospiQuery.data?.context.source ?? kosdaqQuery.data?.context.source}
    >
      {!on ? (
        <FeedUnavailable />
      ) : (
        <div className="mk-command-shell">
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
                      />
                    )}
                  </PartView>
                )}
              </Loaded>
            </div>
          </div>
          <div className="mk-command-summary" data-testid="market-diagnosis" data-mode={isPreMarket ? "premarket" : undefined}>
            {isPreMarket ? (
              <div className="mk-diagnosis-text">
                <div className="mk-diagnosis-head">
                  <span className="ui-badge mk-diagnosis-badge" data-tone="flat" data-kind="premarket">
                    NXT 장전
                  </span>
                </div>
                <p className="mk-diagnosis-line">
                  08:00부터 NXT 거래대금·등락 종목 수·분포·순위를 갱신합니다. 공식 지수·투자자 수급·5축 진단은 09:00 개시 후 집계합니다.
                </p>
              </div>
            ) : diagnosis === null ? (
              <div className="mk-diagnosis-placeholder" aria-hidden="true">
                <span>{BLANK}</span>
              </div>
            ) : (
              <>
                <div className="mk-diagnosis-text">
                  <div className="mk-diagnosis-head">
                    <span className="ui-badge mk-diagnosis-badge" data-tone={diagnosis.tone} data-kind={diagnosis.kind}>
                      {diagnosis.badge}
                    </span>
                    <span className="mk-diagnosis-score mk-num" data-tone={diagnosis.tone}>
                      체력 <strong>{diagnosis.overallScore}</strong>점
                    </span>
                  </div>
                  <p className="mk-diagnosis-line">{diagnosis.summary}</p>
                  <ul className="mk-radar-scores" aria-label="5축 체력 점수">
                    {diagnosis.axes.map((axis) => (
                      <li
                        key={axis.id}
                        tabIndex={0}
                        data-axis={axis.id}
                        data-active={activeAxis === axis.id ? "true" : "false"}
                        onMouseEnter={() => setActiveAxis(axis.id)}
                        onMouseLeave={() => setActiveAxis(null)}
                        onFocus={() => setActiveAxis(axis.id)}
                        onBlur={() => setActiveAxis(null)}
                      >
                        <span className="mk-radar-axis-name">{axis.label}</span>
                        <span className="mk-radar-bar" aria-hidden="true">
                          <i data-tone={diagnosis.tone} style={{ width: `${axis.score}%` }} />
                        </span>
                        <strong className="mk-num">{axis.score}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
                <HealthRadar
                  axes={diagnosis.axes}
                  overallScore={diagnosis.overallScore}
                  tone={diagnosis.tone}
                  activeAxis={activeAxis}
                  onHoverAxis={setActiveAxis}
                />
              </>
            )}
          </div>
        </div>
      )}
    </CardShell>
  );
}
