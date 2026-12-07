import { memo, useMemo, useState, type PointerEvent } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewFuturesFlow } from "../../api/generated/MarketOverviewFuturesFlow";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewPart } from "../../api/generated/MarketOverviewPart";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { useMarketFlow, useMarketIntraday } from "../../api/marketOverview";
import { formatKstClock } from "../../chart/time";
import { useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { CardError, CardShell, EmptyNote, FeedUnavailable, Loaded, MarketBasisBadge, SnapshotBadge } from "./CardPart";
import {
  cumulativeLines,
  extendedBands,
  futuresLinePath,
  futuresValueAt,
  lastFuturesValue,
  lastValues,
  linePath,
  nearestTime,
  spreadLabels,
  SUBJECT_LABEL,
  SUBJECTS,
  valuesAt,
  yFraction,
  zeroY,
  type CumulativeLines,
  type Subject,
} from "./cumulativeLines";
import {
  FUTURES_SUBJECTS,
  futuresTotals,
  hasIntradayFutures,
  signedContracts,
  syncVerdict,
  type FuturesUnit,
  type SyncVerdict,
} from "./futuresFlow";
import { investorTotals } from "./investorTotals";
import { signedEok, toneOf } from "./marketFormat";

const FRAME = { width: 320, height: 120 };
const GRID_FRACTIONS = [0, 0.5, 1] as const;
const LABEL_GAP = 0.12;
const BARS_SKELETON = { shape: "line", minHeight: "var(--mk-skeleton-flow-bars)" } as const;
const LINES_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-flow-lines)" } as const;

function isFuturesUnsupported(part: MarketOverviewPart<MarketOverviewFuturesFlow> | undefined): boolean {
  return part === undefined || (part.status === "failed" && part.error.reason === "unsupported_by_source");
}

function SubjectBars({ totals }: { totals: Record<Subject, number | null> }) {
  const largest = Math.max(1, ...SUBJECTS.map((subject) => Math.abs(totals[subject] ?? 0)));
  return (
    <ul className="mk-bars" aria-label="주체별 순매수 막대">
      {SUBJECTS.map((subject) => {
        const value = totals[subject];
        return (
          <li key={subject} className="mk-bar-row" data-subject={subject} data-eok={value ?? undefined}>
            <span className="mk-bar-label"><i className="mk-swatch" data-series={subject} aria-hidden="true" />{SUBJECT_LABEL[subject]}</span>
            <span className="mk-bar-track">
              {value !== null && <i data-side={toneOf(value)} style={{ width: `${(Math.abs(value) / largest) * 50}%`, [value < 0 ? "right" : "left"]: "50%" }} />}
            </span>
            <span className="mk-bar-value" data-tone={value === null ? "flat" : toneOf(value)}>{value === null ? "—" : signedEok(value)}</span>
          </li>
        );
      })}
    </ul>
  );
}

function FuturesBars({
  flow,
  period,
  unit,
  onUnitChange,
  verdict,
}: {
  flow: MarketOverviewFuturesFlow;
  period: MarketOverviewPeriod;
  unit: FuturesUnit;
  onUnitChange: (unit: FuturesUnit) => void;
  verdict: SyncVerdict;
}) {
  const targetDays = Number(period);
  const totals = useMemo(() => futuresTotals(flow, targetDays), [flow, targetDays]);
  const values = unit === "contracts" && totals.hasContracts ? totals.contracts : totals.eok;
  const largest = Math.max(1, ...FUTURES_SUBJECTS.map((subject) => Math.abs(values[subject] ?? 0)));
  const formatValue = unit === "contracts" && totals.hasContracts ? signedContracts : (v: number | null) => (v === null ? "—" : signedEok(v));

  return (
    <div className="mk-flow-fut" data-testid="futures-section">
      <div className="mk-part-head">
        <h4>코스피200 선물 · 최근 {period}거래일</h4>
        {totals.coverageDays < totals.targetDays && (
          <Badge>원장 {totals.coverageDays}/{totals.targetDays}일</Badge>
        )}
        <span className="mk-fut-sync" data-state={verdict.state} data-testid="futures-sync">{verdict.label}</span>
        <span className="mk-mini-seg mk-fut-unit" role="group" aria-label="선물 단위">
          <button type="button" aria-pressed={unit === "eok"} onClick={() => onUnitChange("eok")}>억원</button>
          <button type="button" aria-pressed={unit === "contracts"} disabled={!totals.hasContracts} onClick={() => onUnitChange("contracts")}>계약</button>
        </span>
      </div>
      {totals.coverageDays === 0 ? (
        <EmptyNote>원장 쌓는 중</EmptyNote>
      ) : (
        <ul className="mk-bars mk-bars-fut" aria-label="선물 주체별 순매수 막대">
          {FUTURES_SUBJECTS.map((subject) => {
            const value = values[subject];
            return (
              <li key={subject} className="mk-bar-row" data-subject={subject} data-futures="true">
                <span className="mk-bar-label">
                  <i className="mk-swatch" data-series={subject} data-futures="true" aria-hidden="true" />
                  {SUBJECT_LABEL[subject]}
                </span>
                <span className="mk-bar-track">
                  {value !== null && (
                    <i
                      data-side={toneOf(value)}
                      data-futures="true"
                      style={{ width: `${(Math.abs(value) / largest) * 50}%`, [value < 0 ? "right" : "left"]: "50%" }}
                    />
                  )}
                </span>
                <span className="mk-bar-value" data-tone={value === null ? "flat" : toneOf(value)}>
                  {formatValue(value)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const LinesPlot = memo(function LinesPlot({ lines }: { lines: CumulativeLines }) {
  const zero = zeroY(lines, FRAME);
  const bands = extendedBands(lines, FRAME);
  return (
    <svg className="mk-lines-plot" viewBox={`0 0 ${FRAME.width} ${FRAME.height}`} role="img" aria-label="장중 누적선" preserveAspectRatio="none">
      {bands.map((band, index) => (
        <rect key={index} className="mk-lines-ext" x={band.x} y={0} width={band.width} height={FRAME.height} />
      ))}
      {GRID_FRACTIONS.map((fraction) => (
        <line key={fraction} className="mk-lines-grid" x1={0} x2={FRAME.width} y1={fraction * FRAME.height} y2={fraction * FRAME.height} vectorEffect="non-scaling-stroke" />
      ))}
      <line className="mk-lines-zero" x1={0} x2={FRAME.width} y1={zero} y2={zero} />
      {SUBJECTS.map((subject) => (
        <path key={subject} className="mk-line" data-subject={subject} d={linePath(lines, subject, FRAME)} vectorEffect="non-scaling-stroke" />
      ))}
      {lines.futuresForeign.length > 0 && (
        <path
          className="mk-line"
          data-subject="futuresForeign"
          data-futures="true"
          d={futuresLinePath(lines, FRAME)}
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
});

function LineEnds({ lines }: { lines: CumulativeLines }) {
  const ends = useMemo(() => {
    const last = lastValues(lines);
    const items: Array<{ key: string; subject: string; label: string; eok: number; futures: boolean }> = SUBJECTS
      .filter((subject) => last[subject] !== null)
      .map((subject) => ({ key: subject, subject, label: SUBJECT_LABEL[subject], eok: last[subject]!, futures: false }));
    const futEnd = lastFuturesValue(lines);
    if (futEnd !== null) {
      items.push({ key: "futuresForeign", subject: "futuresForeign", label: "선물 외국인", eok: futEnd, futures: true });
    }
    const spread = spreadLabels(items.map((item) => yFraction(lines, item.eok)), LABEL_GAP);
    return items.map((item, index) => ({ ...item, top: spread[index]! }));
  }, [lines]);
  return (
    <ul className="mk-lines-ends" aria-label="선 끝 값">
      {ends.map((end) => (
        <li key={end.key} data-subject={end.subject} data-futures={end.futures ? "true" : undefined} style={{ top: `${end.top * 100}%` }}>
          {end.label} {signedEok(end.eok)}
        </li>
      ))}
    </ul>
  );
}

function LinesPointer({ lines }: { lines: CumulativeLines }) {
  const [at, setAt] = useState<number | null>(null);
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(box.width, 1)));
    setAt(nearestTime(lines, lines.from + fraction * (lines.to - lines.from)));
  };
  const left = at === null ? 0 : ((at - lines.from) / Math.max(lines.to - lines.from, 1)) * 100;
  const values = at === null ? null : valuesAt(lines, at);
  const futuresVal = at === null || lines.futuresForeign.length === 0 ? null : futuresValueAt(lines, at);
  return (
    <div className="mk-lines-pointer" onPointerMove={onMove} onPointerLeave={() => setAt(null)} data-testid="flow-pointer">
      {at !== null && values !== null && (
        <>
          <span className="mk-lines-cursor" style={{ left: `${left}%` }} />
          <div className="mk-lines-tip" role="tooltip" data-side={left > 55 ? "left" : "right"} style={{ left: `${left}%` }}>
            <strong>{formatKstClock(at)}</strong>
            {SUBJECTS.map((subject) => (
              <span key={subject} data-subject={subject}><i className="mk-swatch" data-series={subject} aria-hidden="true" />{SUBJECT_LABEL[subject]} {values[subject] === null ? "—" : signedEok(values[subject])}</span>
            ))}
            {lines.futuresForeign.length > 0 && (
              <>
                <hr className="mk-lines-tip-sep" />
                <span data-subject="futuresForeign" data-futures="true">
                  <i className="mk-swatch" data-series="foreign" data-futures="true" aria-hidden="true" />
                  선물 외국인 {futuresVal === null ? "—" : signedEok(futuresVal)}
                </span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function IntradayLines({
  query,
  on,
  overlayAvailable,
  overlayActive,
  unit,
  onOverlayChange,
}: {
  query: ReturnType<typeof useMarketIntraday>;
  on: boolean;
  overlayAvailable: boolean;
  overlayActive: boolean;
  unit: FuturesUnit;
  onOverlayChange: (overlay: boolean) => void;
}) {
  return (
    <section className="mk-flow-part mk-flow-lines" aria-label="오늘 누적선">
      <div className="mk-part-head">
        <h4>오늘 누적선</h4>
        <SnapshotBadge day={query.data?.snapshotDay} />
        {overlayAvailable && (
          <span className="mk-mini-seg mk-flow-overlay-seg" role="group" aria-label="선물 겹치기">
            <button type="button" aria-pressed={!overlayActive} onClick={() => onOverlayChange(false)}>현물만</button>
            <button
              type="button"
              aria-pressed={overlayActive}
              disabled={unit === "contracts"}
              title={unit === "contracts" ? "계약 단위는 현물 축에 겹치지 않습니다" : undefined}
              onClick={() => onOverlayChange(true)}
            >
              선물 겹치기
            </button>
          </span>
        )}
      </div>
      {!on ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="장중 누적선" skeleton={LINES_SKELETON}>
          {(flow) => {
            const lines = cumulativeLines(flow.points, { includeFutures: overlayActive });
            if (lines === null) {
              return (
                <EmptyNote>
                  {flow.context.phase === "preMarket" ? "투자자·프로그램 장중 누적선은 09:00 개시 후 집계합니다" : "오늘 쌓인 장중 표본이 없습니다"}
                </EmptyNote>
              );
            }
            const ticks = [lines.max, (lines.max + lines.min) / 2, lines.min];
            const middle = Math.round((lines.from + lines.to) / 2);
            return (
              <div className="mk-lines">
                <ul className="mk-lines-yaxis" aria-hidden="true">
                  {ticks.map((eok, index) => <li key={index}>{signedEok(Math.round(eok))}</li>)}
                </ul>
                <div className="mk-lines-body">
                  <LinesPlot lines={lines} />
                  <LinesPointer lines={lines} />
                </div>
                <LineEnds lines={lines} />
                <ul className="mk-lines-xaxis" aria-hidden="true">
                  {[lines.from, middle, lines.to].map((at) => <li key={at}>{formatKstClock(at)}</li>)}
                </ul>
                <ul className="mk-legend" aria-label="누적선 범례">
                  {SUBJECTS.map((subject) => (
                    <li key={subject} data-subject={subject}><i className="mk-swatch" data-series={subject} aria-hidden="true" />{SUBJECT_LABEL[subject]}</li>
                  ))}
                  {lines.futuresForeign.length > 0 && (
                    <li data-subject="futuresForeign" data-futures="true">
                      <i className="mk-swatch" data-series="foreign" data-futures="true" aria-hidden="true" />
                      선물 외국인
                    </li>
                  )}
                </ul>
              </div>
            );
          }}
        </Loaded>
      )}
    </section>
  );
}

export function FlowCard({
  scope,
  market,
  period,
  enabled,
  onScopeChange,
}: {
  scope: MarketOverviewScope;
  market: Market;
  period: MarketOverviewPeriod;
  enabled: boolean;
  onScopeChange?: (scope: MarketOverviewScope) => void;
}) {
  const on = useOverviewOn("flow");
  const intradayOn = useOverviewOn("intradayFlow");
  const query = useMarketFlow(market, period, { enabled: enabled && on });
  const intradayQuery = useMarketIntraday(market, { enabled: enabled && intradayOn });
  const [unit, setUnit] = useState<FuturesUnit>("eok");
  const [overlay, setOverlay] = useState(false);

  const futuresPart = query.data?.futures;
  const futuresUnsupported = query.data !== undefined && isFuturesUnsupported(futuresPart);
  const intradayPoints: readonly MarketOverviewIntradayPoint[] = intradayQuery.data?.points ?? [];
  const verdict = useMemo(() => syncVerdict(intradayPoints), [intradayPoints]);
  const hasContracts = useMemo(
    () => (futuresPart?.status === "ok" ? futuresTotals(futuresPart.value, Number(period)).hasContracts : false),
    [futuresPart, period],
  );
  const effectiveUnit: FuturesUnit = unit === "contracts" && hasContracts ? "contracts" : "eok";
  const overlayAvailable = market === "kospi" && !futuresUnsupported && hasIntradayFutures(intradayPoints);
  const overlayActive = overlayAvailable && overlay && effectiveUnit === "eok";

  return (
    <CardShell
      title="누가 사고 파나"
      card="flow"
      basis={
        <>
          <MarketBasisBadge scope={scope} />
          <Badge>{period}일</Badge>
          {query.data?.context.phase === "preMarket" && <Badge>당일 수급 09:00 개시</Badge>}
          {futuresUnsupported && <Badge>지수선물: 한투 연결 시</Badge>}
        </>
      }
      source={query.data?.context.source}
    >
      <div className="mk-flow">
        <section className="mk-flow-part" aria-label="주체별 순매수">
          <h4>주체별 순매수 · 최근 {period}거래일</h4>
          {!on ? <FeedUnavailable /> : <Loaded query={query} label="주체별 수급" skeleton={BARS_SKELETON}>
            {(card) => {
              const investors = card.investors.status === "ok" ? card.investors.value : null;
              const program = card.program.status === "ok" ? card.program.value : null;
              const failed = card.investors.status === "failed" ? card.investors.error.message : card.program.status === "failed" ? card.program.error.message : null;
              const futures = card.futures;
              const isPreMarket = card.context.phase === "preMarket";
              return (
                <>
                  {isPreMarket && investors !== null && investors.length === 0 && failed === null ? (
                    <EmptyNote>당일 투자자 수급은 09:00 개시 후 집계합니다</EmptyNote>
                  ) : (
                    <>
                      <SubjectBars totals={investorTotals(investors, program)} />
                      {isPreMarket && investors !== null && investors.length > 0 && (
                        <p className="mk-part-note">직전 거래일 확정 기준 · 당일 투자자 수급은 09:00 개시 후 집계합니다</p>
                      )}
                    </>
                  )}
                  {failed !== null && <CardError message={failed} />}
                  {futures?.status === "ok" && (
                    market === "kosdaq" ? (
                      <div className="mk-fut-fold" data-testid="futures-kosdaq-note">
                        <span>지수선물은 코스피200 기준입니다 · </span>
                        <button type="button" className="mk-fut-link" onClick={() => onScopeChange?.("kospi")}>
                          코스피로 보기
                        </button>
                      </div>
                    ) : (
                      <FuturesBars
                        flow={futures.value}
                        period={period}
                        unit={effectiveUnit}
                        onUnitChange={setUnit}
                        verdict={verdict}
                      />
                    )
                  )}
                  {futures?.status === "failed" && futures.error.reason !== "unsupported_by_source" && (
                    <CardError message={futures.error.message} code={futures.error.code} />
                  )}
                </>
              );
            }}
          </Loaded>}
        </section>
        <IntradayLines
          query={intradayQuery}
          on={intradayOn}
          overlayAvailable={overlayAvailable}
          overlayActive={overlayActive}
          unit={effectiveUnit}
          onOverlayChange={setOverlay}
        />
      </div>
    </CardShell>
  );
}
