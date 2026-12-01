import { type MouseEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Segmented } from "../ui/Segmented";
import {
  formatCompactWon,
  formatPct,
  matchTradeFilter,
  metricValueOf,
  resolveNote,
  toneClass,
  tradePnl,
} from "./journalEngine";
import { useJournalStore } from "./journalStore";
import { DEFAULT_TAGS, type JournalFilterKey, type JournalTrade } from "./journalTypes";
import {
  HoldMirrorChart,
  HoldScatterChart,
  StyleQuadChart,
  StyleStripChart,
} from "./JournalWhereStyleHoldCharts";
import {
  TimeMatrixChart,
  TimeRibbonChart,
  WhereTooltip,
  type WhereTooltipState,
} from "./JournalWhereTimeCharts";
import {
  aggregateWhere,
  buildHoldConclusion,
  buildStyleConclusion,
  buildTimeConclusion,
  formatProfitRatio,
  formatWhereWon,
  formatWinRate,
  resolveDefaultStyleTab,
  STYLE_QUAD_MIN_TRADES,
  WHERE_STYLES,
  type WhereConclusionSegment,
  type WhereHoldTab,
  type WhereStyleTab,
  type WhereTimeTab,
  type WhereTooltipContent,
} from "./journalWhereModel";

interface Props {
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredListCount: number;
  readonly onScrollTop: () => void;
}

interface DivRowProps {
  readonly label: string;
  readonly sub: string;
  readonly val: number;
  readonly maxAbs: number;
  readonly mainText: string;
  readonly secText: string;
  readonly isCount: boolean;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly testId?: string;
}

function DivergingRow({ label, sub, val, maxAbs, mainText, secText, isCount, active, onClick, testId }: DivRowProps) {
  const widthPct = maxAbs > 0 && val !== 0 ? Math.max(4, Math.min(100, (Math.abs(val) / maxAbs) * 100)) : 0;
  const isPos = val >= 0;
  const tone = isCount ? "" : toneClass(val);
  return (
    <button
      type="button"
      className="jrn-div-row"
      aria-pressed={active}
      data-testid={testId}
      onClick={onClick}
    >
      <div className="jrn-div-l">
        <span className="jrn-div-name">{label}</span>
        {sub !== "" && <span className="jrn-div-sub">{sub}</span>}
      </div>
      <div className="jrn-div-track">
        <div className="jrn-div-neg">
          {!isCount && !isPos && val !== 0 && <div className="jrn-div-bar-neg" style={{ width: `${widthPct.toFixed(1)}%` }} />}
        </div>
        <div className="jrn-div-pos">
          {isCount && val > 0 ? (
            <div className="jrn-div-bar-ink" style={{ width: `${widthPct.toFixed(1)}%` }} />
          ) : (
            !isCount && isPos && val !== 0 && <div className="jrn-div-bar-pos" style={{ width: `${widthPct.toFixed(1)}%` }} />
          )}
        </div>
      </div>
      <div className="jrn-div-r">
        <span className={`jrn-div-main${tone ? ` jrn-${tone}` : ""}`}>{mainText}</span>
        {secText !== "" && <span className="jrn-div-sec">{secText}</span>}
      </div>
    </button>
  );
}

function ConclusionText({
  segments,
  testId,
}: {
  readonly segments: readonly WhereConclusionSegment[];
  readonly testId: string;
}) {
  return (
    <p className="jrn-v2-conclusion" data-testid={testId}>
      {segments.map((seg, idx) => {
        if (seg.emphasis === "up") return <b key={idx} className="jrn-up">{seg.text}</b>;
        if (seg.emphasis === "dn") return <b key={idx} className="jrn-dn">{seg.text}</b>;
        if (seg.emphasis === "strong") return <b key={idx}>{seg.text}</b>;
        return <span key={idx}>{seg.text}</span>;
      })}
    </p>
  );
}

function usePlotWidth(ref: RefObject<HTMLDivElement | null>, minWidth = 660): number {
  const [width, setWidth] = useState(minWidth);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const sync = () => {
      const next = Math.max(minWidth, Math.floor(el.clientWidth));
      setWidth((prev) => (prev === next ? prev : next));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, minWidth]);

  return width;
}

export function JournalWhereSection({ periodTrades, filteredListCount, onScrollTop }: Props) {
  const filters = useJournalStore((s) => s.filters);
  const afterCost = useJournalStore((s) => s.afterCost);
  const metric = useJournalStore((s) => s.metric);
  const notes = useJournalStore((s) => s.notes);
  const setMetric = useJournalStore((s) => s.setMetric);
  const toggleFilter = useJournalStore((s) => s.toggleFilter);

  const [timeTab, setTimeTab] = useState<WhereTimeTab>("ribbon");
  const [holdTab, setHoldTab] = useState<WhereHoldTab>("mirror");
  const [styleTabOverride, setStyleTabOverride] = useState<{
    readonly small: boolean;
    readonly tab: WhereStyleTab;
  } | null>(null);
  const [tip, setTip] = useState<WhereTooltipState | null>(null);

  const timePlotRef = useRef<HTMLDivElement | null>(null);
  const stylePlotRef = useRef<HTMLDivElement | null>(null);
  const holdPlotRef = useRef<HTMLDivElement | null>(null);

  const timeWidth = usePlotWidth(timePlotRef, 660);
  const styleWidth = usePlotWidth(stylePlotRef, 660);
  const holdWidth = usePlotWidth(holdPlotRef, 660);

  const isCount = metric === "n";
  const hasAnyFilter = Object.values(filters).some((v) => v !== null);

  const fmtMain = (n: number, p: number, b: number) =>
    n === 0 ? "—" : metric === "pnl" ? formatCompactWon(p) : metric === "ret" ? formatPct(b > 0 ? (p / b) * 100 : 0) : `${n}건`;
  const fmtSec = (n: number, p: number, b: number) =>
    n === 0 ? "" : metric === "pnl" ? formatPct(b > 0 ? (p / b) * 100 : 0) : formatCompactWon(p);

  const tradesExcept = useCallback(
    (except: JournalFilterKey) =>
      periodTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, except)),
    [periodTrades, filters, notes, afterCost],
  );

  const timeTrades = useMemo(
    () => tradesExcept(timeTab === "ribbon" ? "slot" : "matrixCell"),
    [tradesExcept, timeTab],
  );
  const styleTrades = useMemo(() => tradesExcept("style"), [tradesExcept]);
  const holdTrades = useMemo(() => tradesExcept("hold"), [tradesExcept]);

  const isSmallStyleSample = styleTrades.length < STYLE_QUAD_MIN_TRADES;

  useEffect(() => {
    setStyleTabOverride(null);
  }, [isSmallStyleSample]);

  const activeStyleTab: WhereStyleTab =
    styleTabOverride !== null && styleTabOverride.small === isSmallStyleSample
      ? styleTabOverride.tab
      : resolveDefaultStyleTab(styleTrades.length);

  const timeConclusion = useMemo(
    () => buildTimeConclusion(timeTrades, afterCost),
    [timeTrades, afterCost],
  );
  const styleConclusion = useMemo(
    () => buildStyleConclusion(styleTrades, afterCost),
    [styleTrades, afterCost],
  );
  const holdConclusion = useMemo(
    () => buildHoldConclusion(holdTrades, afterCost),
    [holdTrades, afterCost],
  );

  const styleCardStats = useMemo(
    () =>
      WHERE_STYLES.map((style) => ({
        style,
        agg: aggregateWhere(
          styleTrades.filter((t) => t.styleIdx === style.idx),
          afterCost,
        ),
      })),
    [styleTrades, afterCost],
  );

  const tagStats = useMemo(() => {
    const map = new Map<string, { tag: string; n: number; p: number }>(
      DEFAULT_TAGS.map((tg) => [tg, { tag: tg, n: 0, p: 0 }]),
    );
    for (const t of tradesExcept("tag")) {
      const tp = tradePnl(t, afterCost);
      for (const tg of resolveNote(t, notes).tags) {
        const cur = map.get(tg) ?? { tag: tg, n: 0, p: 0 };
        cur.n += 1;
        cur.p += tp;
        map.set(tg, cur);
      }
    }
    return [...map.values()]
      .filter((x) => x.n > 0 || filters.tag === x.tag)
      .sort((a, b) => b.n - a.n);
  }, [tradesExcept, afterCost, notes, filters.tag]);

  const symRows = useMemo(() => {
    const map = new Map<string, { code: string; name: string; n: number; w: number; p: number; b: number }>();
    for (const t of tradesExcept("sym")) {
      const cur = map.get(t.code) ?? { code: t.code, name: t.name, n: 0, w: 0, p: 0, b: 0 };
      const tp = tradePnl(t, afterCost);
      cur.n += 1;
      cur.p += tp;
      cur.b += t.buyAmt;
      if (tp > 0) cur.w += 1;
      map.set(t.code, cur);
    }
    const list = [...map.values()].sort(
      (a, b) => metricValueOf(b.p, b.b, b.n, metric) - metricValueOf(a.p, a.b, a.n, metric),
    );
    const maxAbs = Math.max(1e-6, ...list.map((g) => Math.abs(metricValueOf(g.p, g.b, g.n, metric))));
    return { list, maxAbs };
  }, [tradesExcept, afterCost, metric]);

  const handleHover = useCallback((content: WhereTooltipContent, e: MouseEvent<SVGElement>) => {
    setTip({ content, clientX: e.clientX, clientY: e.clientY });
  }, []);

  const handleLeave = useCallback(() => {
    setTip(null);
  }, []);

  const handleTimeTabChange = (next: WhereTimeTab) => {
    setTip(null);
    setTimeTab(next);
  };

  const handleStyleTabChange = (next: WhereStyleTab) => {
    setTip(null);
    setStyleTabOverride({ small: isSmallStyleSample, tab: next });
  };

  const handleHoldTabChange = (next: WhereHoldTab) => {
    setTip(null);
    setHoldTab(next);
  };

  return (
    <section className="jrn-where" data-testid="journal-where-section" aria-label="매매 패턴 및 조건 분해">
      <div className="jrn-band-head">
        <h2 className="jrn-band-title">어디서 벌고 잃었나</h2>
        <span className="jrn-grow" />
        {hasAnyFilter && (
          <button
            type="button"
            className="jrn-route-btn"
            data-testid="journal-where-jump-top"
            onClick={onScrollTop}
          >
            {`↑ ${filteredListCount}건 보기`}
          </button>
        )}
      </div>

      <div className="jrn-v2-stack">
        <article className="jrn-v2-card" data-testid="journal-where-time-card">
          <div className="jrn-v2-card-hd">
            <div className="jrn-v2-card-title-col">
              <span className="jrn-v2-kicker">01 · 매매시간</span>
              <h3>언제 벌고 잃나</h3>
              <ConclusionText segments={timeConclusion} testId="journal-where-time-conclusion" />
            </div>
            <Segmented
              label="매매시간 차트"
              mode="pressed"
              size="sm"
              value={timeTab}
              options={[
                { value: "ribbon", label: "손익 리본" },
                { value: "matrix", label: "진입→청산 흐름" },
              ]}
              onChange={handleTimeTabChange}
            />
          </div>

          <div className="jrn-v2-card-body">
            <div className="jrn-v2-ctitle">
              <b>{timeTab === "ribbon" ? "손익 리본 + 체결 스트립" : "진입 → 청산 매트릭스"}</b>
              <span>
                {timeTab === "ribbon"
                  ? "진입 시각순 누적 손익과 시간대별 매수·매도 체결"
                  : "칸 숫자는 거래 수, 색은 순손익"}
              </span>
            </div>

            <div ref={timePlotRef} className="jrn-v2-plot">
              {timeTrades.length === 0 ? (
                <div className="jrn-v2-empty">표시할 거래가 없습니다</div>
              ) : timeTab === "ribbon" ? (
                <TimeRibbonChart
                  trades={timeTrades}
                  afterCost={afterCost}
                  width={timeWidth}
                  activeSlot={filters.slot}
                  onToggleSlot={(slot) => toggleFilter("slot", slot)}
                  onHover={handleHover}
                  onLeave={handleLeave}
                />
              ) : (
                <TimeMatrixChart
                  trades={timeTrades}
                  afterCost={afterCost}
                  width={timeWidth}
                  activeMatrixCell={filters.matrixCell}
                  onToggleMatrixCell={(key) => toggleFilter("matrixCell", key)}
                  onHover={handleHover}
                  onLeave={handleLeave}
                />
              )}
            </div>

            <div className="jrn-v2-legend">
              <span><i className="jrn-v2-lg-dot jrn-bg-up" />수익</span>
              <span><i className="jrn-v2-lg-dot jrn-bg-dn" />손실</span>
              {timeTab === "ribbon" ? (
                <>
                  <span><i className="jrn-v2-lg-tk" />체결 1건</span>
                  <span className="jrn-mute">가로축은 세션 단위 균등 폭(장초반 30분·동시호가를 넓게 표시)</span>
                </>
              ) : (
                <>
                  <span className="jrn-mute">색이 진할수록 금액이 큼</span>
                  <span className="jrn-mute">옅은 칸은 일어날 수 없는 조합(청산이 진입보다 앞)</span>
                </>
              )}
            </div>
          </div>
        </article>

        <article className="jrn-v2-card" data-testid="journal-where-style-card">
          <div className="jrn-v2-card-hd">
            <div className="jrn-v2-card-title-col">
              <div className="jrn-v2-kicker-row">
                <span className="jrn-v2-kicker">02 · 진입방식</span>
                {isSmallStyleSample && styleTrades.length > 0 && (
                  <span className="jrn-v2-thin-pill" data-testid="journal-where-style-auto-note">
                    {`표본 ${STYLE_QUAD_MIN_TRADES}건 미만 · 분포 스트립 기본 표시`}
                  </span>
                )}
              </div>
              <h3>어떤 방식으로 벌고 잃나</h3>
              <ConclusionText segments={styleConclusion} testId="journal-where-style-conclusion" />
            </div>
            <Segmented
              label="진입방식 차트"
              mode="pressed"
              size="sm"
              value={activeStyleTab}
              options={[
                { value: "quad", label: "기대값 지도" },
                { value: "strip", label: "분포 스트립" },
              ]}
              onChange={handleStyleTabChange}
            />
          </div>

          <div className="jrn-v2-card-body">
            <div className="jrn-v2-ctitle">
              <b>{activeStyleTab === "quad" ? "기대값 지도" : "거래별 수익률 분포"}</b>
              <span>
                {activeStyleTab === "quad"
                  ? "승률 × 손익비, 원 크기는 거래 수"
                  : "점 하나가 거래 한 건"}
              </span>
            </div>

            <div ref={stylePlotRef} className="jrn-v2-plot">
              {styleTrades.length === 0 ? (
                <div className="jrn-v2-empty">표시할 거래가 없습니다</div>
              ) : activeStyleTab === "quad" ? (
                <StyleQuadChart
                  trades={styleTrades}
                  afterCost={afterCost}
                  width={styleWidth}
                  activeStyle={filters.style}
                  onToggleStyle={(styleIdx) => toggleFilter("style", styleIdx)}
                  onHover={handleHover}
                  onLeave={handleLeave}
                />
              ) : (
                <StyleStripChart
                  trades={styleTrades}
                  afterCost={afterCost}
                  width={styleWidth}
                  activeStyle={filters.style}
                  onToggleStyle={(styleIdx) => toggleFilter("style", styleIdx)}
                  onHover={handleHover}
                  onLeave={handleLeave}
                />
              )}
            </div>

            <div className="jrn-v2-legend">
              {activeStyleTab === "quad" ? (
                WHERE_STYLES.map((s) => (
                  <span key={s.idx}>
                    <i className={`jrn-v2-lg-dot jrn-v2-bg-s${s.idx}`} />
                    {s.name}
                    {" "}
                    <span className="jrn-mute">{s.sub}</span>
                  </span>
                ))
              ) : (
                <>
                  <span><i className="jrn-v2-lg-dot jrn-bg-up" />수익</span>
                  <span><i className="jrn-v2-lg-dot jrn-bg-dn" />손실</span>
                  <span><i className="jrn-v2-lg-tk jrn-v2-lg-tk-ink" />평균 수익 · 평균 손실</span>
                </>
              )}
            </div>

            <div
              className={`jrn-v2-stats${filters.style !== null ? " jrn-has-sel" : ""}`}
              data-testid="journal-where-style-cards"
            >
              {styleCardStats.map(({ style, agg }) => {
                const freqPct = styleTrades.length > 0 ? (agg.n / styleTrades.length) * 100 : 0;
                const netTone = toneClass(agg.net);
                return (
                  <button
                    key={style.idx}
                    type="button"
                    className="jrn-v2-stat"
                    aria-pressed={filters.style === style.idx}
                    data-testid={`journal-style-card-${style.idx}`}
                    onClick={() => toggleFilter("style", style.idx)}
                  >
                    <div className="jrn-v2-stat-head">
                      <i className={`jrn-v2-lg-dot jrn-v2-bg-s${style.idx}`} />
                      <b>{style.name}</b>
                      <span>{style.sub}</span>
                    </div>
                    {agg.n > 0 ? (
                      <>
                        <div className={`jrn-v2-stat-tot${netTone ? ` jrn-${netTone}` : ""}`}>
                          {formatWhereWon(agg.net)}
                        </div>
                        <div className="jrn-v2-freq" aria-hidden="true">
                          <span className={`jrn-v2-bg-s${style.idx}`} style={{ width: `${freqPct.toFixed(1)}%` }} />
                        </div>
                        <dl className="jrn-v2-stat-dl">
                          <dt>빈도</dt>
                          <dd>{`${agg.n}건 · ${Math.round(freqPct)}%`}</dd>
                          <dt>승률</dt>
                          <dd>{formatWinRate(agg.wr)}</dd>
                          <dt>평균 수익</dt>
                          <dd className={agg.aw !== null ? "jrn-up" : "jrn-mute"}>{formatWhereWon(agg.aw)}</dd>
                          <dt>평균 손실</dt>
                          <dd className={agg.al !== null ? "jrn-dn" : "jrn-mute"}>{formatWhereWon(agg.al)}</dd>
                          <dt>손익비</dt>
                          <dd>{formatProfitRatio(agg.pf)}</dd>
                        </dl>
                      </>
                    ) : (
                      <>
                        <div className="jrn-v2-stat-tot jrn-mute">—</div>
                        <dl className="jrn-v2-stat-dl">
                          <dt>빈도</dt>
                          <dd>0건</dd>
                        </dl>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </article>

        <article className="jrn-v2-card" data-testid="journal-where-hold-card">
          <div className="jrn-v2-card-hd">
            <div className="jrn-v2-card-title-col">
              <span className="jrn-v2-kicker">03 · 보유기간</span>
              <h3>얼마나 들고 있을 때 벌고 잃나</h3>
              <ConclusionText segments={holdConclusion} testId="journal-where-hold-conclusion" />
            </div>
            <Segmented
              label="보유기간 차트"
              mode="pressed"
              size="sm"
              value={holdTab}
              options={[
                { value: "mirror", label: "미러 분포" },
                { value: "scatter", label: "보유 × 수익률" },
              ]}
              onChange={handleHoldTabChange}
            />
          </div>

          <div className="jrn-v2-card-body">
            <div className="jrn-v2-ctitle">
              <b>{holdTab === "mirror" ? "미러 분포 + 보유시간 비교" : "보유시간 × 수익률 산점도"}</b>
              <span>
                {holdTab === "mirror"
                  ? "위는 번 돈, 아래는 잃은 돈, 하단 띠는 수익·손실 보유시간 중앙값"
                  : "점 하나가 거래 한 건"}
              </span>
            </div>

            <div ref={holdPlotRef} className="jrn-v2-plot">
              {holdTrades.length === 0 ? (
                <div className="jrn-v2-empty">표시할 거래가 없습니다</div>
              ) : holdTab === "mirror" ? (
                <HoldMirrorChart
                  trades={holdTrades}
                  afterCost={afterCost}
                  width={holdWidth}
                  activeHold={filters.hold}
                  onToggleHold={(holdIdx) => toggleFilter("hold", holdIdx)}
                  onHover={handleHover}
                  onLeave={handleLeave}
                />
              ) : (
                <HoldScatterChart
                  trades={holdTrades}
                  afterCost={afterCost}
                  width={holdWidth}
                  activeHold={filters.hold}
                  onToggleHold={(holdIdx) => toggleFilter("hold", holdIdx)}
                  onHover={handleHover}
                  onLeave={handleLeave}
                />
              )}
            </div>

            <div className="jrn-v2-legend">
              <span><i className="jrn-v2-lg-dot jrn-bg-up" />수익</span>
              <span><i className="jrn-v2-lg-dot jrn-bg-dn" />손실</span>
              {holdTab === "mirror" ? (
                <span>
                  <i className="jrn-v2-lg-tk jrn-bg-up" />
                  <i className="jrn-v2-lg-tk jrn-bg-dn jrn-v2-lg-tk-pair" />
                  거래 1건의 보유시간
                </span>
              ) : (
                <>
                  <span><i className="jrn-v2-lg-ln" />구간 중앙값</span>
                  <span><i className="jrn-v2-lg-bar" />가운데 절반이 들어가는 범위</span>
                </>
              )}
            </div>
          </div>
        </article>
      </div>

      <div className="jrn-where-tail">
        <article className="jrn-v2-card jrn-v2-tail-card" data-testid="journal-where-tags-card">
          <div className="jrn-fc-head">
            <span className="jrn-fc-title">복기 태그</span>
          </div>
          <div className={`jrn-tag-cloud${filters.tag !== null ? " jrn-has-sel" : ""}`}>
            {tagStats.length === 0 ? (
              <span className="jrn-mute">태그 없음</span>
            ) : (
              tagStats.map((x) => (
                <button
                  key={x.tag}
                  type="button"
                  className="ui-chip jrn-tag-chip"
                  aria-pressed={filters.tag === x.tag}
                  onClick={() => toggleFilter("tag", x.tag)}
                >
                  <span className={`jrn-tag-dot${x.p > 0 ? " jrn-bg-up" : x.p < 0 ? " jrn-bg-dn" : ""}`} />
                  <span>{`#${x.tag}`}</span>
                  <em>{`${x.n} · ${formatCompactWon(x.p)}`}</em>
                </button>
              ))
            )}
          </div>
        </article>

        <article className="jrn-v2-card jrn-v2-tail-card" data-testid="journal-where-symbols-card">
          <div className="jrn-fc-head">
            <span className="jrn-fc-title">종목별 실현손익</span>
            <span className="jrn-fc-meta">{`${symRows.list.length}개 종목`}</span>
            <span className="jrn-grow" />
            <Segmented
              label="비교 기준"
              mode="pressed"
              size="xs"
              value={metric}
              options={[
                { value: "pnl", label: "손익" },
                { value: "ret", label: "수익률" },
                { value: "n", label: "건수" },
              ]}
              onChange={setMetric}
            />
          </div>
          <div className={`jrn-div-list jrn-div-scroll${filters.sym !== null ? " jrn-has-sel" : ""}`}>
            {symRows.list.length === 0 ? (
              <span className="jrn-mute">거래 없음</span>
            ) : (
              symRows.list.map((g) => (
                <DivergingRow
                  key={g.code}
                  label={g.name}
                  sub={`${g.n}건 · 승률 ${g.n > 0 ? Math.round((g.w / g.n) * 100) : 0}%`}
                  val={metricValueOf(g.p, g.b, g.n, metric)}
                  maxAbs={symRows.maxAbs}
                  mainText={fmtMain(g.n, g.p, g.b)}
                  secText={fmtSec(g.n, g.p, g.b)}
                  isCount={isCount}
                  active={filters.sym === g.code}
                  onClick={() => toggleFilter("sym", g.code)}
                />
              ))
            )}
          </div>
        </article>
      </div>

      <WhereTooltip tip={tip} />
    </section>
  );
}
