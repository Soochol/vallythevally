import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { matchTradeFilter, resolveNote } from "./journalEngine";
import type { HitHost } from "./hitHost";
import { JournalWherePart } from "./JournalWherePart";
import { buildTagConclusion, holdRows, styleRows, tagRows, timeRows } from "./journalWhereParts";
import { WhereTable } from "./WhereTable";
import type { PatternIndex } from "./journalPatternConditions";
import { useJournalStore } from "./journalStore";
import { STRIP_MARKER_ROW_HEIGHT, type StripLaneDef } from "./journalWhereChartModels";
import { usePlotWidth } from "./usePlotWidth";
import { type JournalFilterKey, type JournalTrade } from "./journalTypes";
import {
  HoldMirrorChart,
  HoldScatterChart,
  StyleQuadChart,
  LaneStripChart,
} from "./JournalWhereStyleHoldCharts";
import {
  TimeMatrixChart,
  TimeRibbonChart,
  WhereTooltip,
  type WhereTooltipState,
} from "./JournalWhereTimeCharts";
import {
  buildHoldConclusion,
  buildStyleConclusion,
  buildTimeConclusion,
  resolveDefaultStyleTab,
  STYLE_QUAD_MIN_TRADES,
  WHERE_STYLES,
  type WhereHoldTab,
  type WhereStyleTab,
  type WhereTimeTab,
  type WhereTooltipContent,
} from "./journalWhereModel";

const TAG_ROW_HEIGHT = 56;
const STYLE_LANES: readonly StripLaneDef[] = WHERE_STYLES.map((style) => ({
  key: String(style.idx),
  label: style.name,
  toneClass: `jrn-v2-s${style.idx}-fill`,
  has: (trade) => trade.styleIdx === style.idx,
}));

interface Props {
  readonly periodTrades: readonly JournalTrade[];
  readonly patternIndex: PatternIndex;
  readonly filteredListCount: number;
  readonly onScrollTop: () => void;
  readonly hitHost: HitHost | null;
  readonly hits: ReactNode;
  readonly receiving: boolean;
}

export function JournalWhereSection({ periodTrades, patternIndex, filteredListCount, onScrollTop, hitHost, hits, receiving }: Props) {
  const emptyLabel = receiving ? "받는 중" : "거래 없음";
  const filters = useJournalStore((s) => s.filters);
  const afterCost = useJournalStore((s) => s.afterCost);
  const notes = useJournalStore((s) => s.notes);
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
  const tagPlotRef = useRef<HTMLDivElement | null>(null);

  const timeWidth = usePlotWidth(timePlotRef, 660);
  const styleWidth = usePlotWidth(stylePlotRef, 660);
  const holdWidth = usePlotWidth(holdPlotRef, 660);
  const tagWidth = usePlotWidth(tagPlotRef, 660);

  const hasAnyFilter = Object.values(filters).some((v) => v !== null);

  const tradesExcept = useCallback(
    (except: JournalFilterKey) =>
      periodTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, patternIndex, except)),
    [periodTrades, filters, notes, afterCost, patternIndex],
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

  const tagTrades = useMemo(() => tradesExcept("tag"), [tradesExcept]);
  const tagsOf = useCallback((trade: JournalTrade) => resolveNote(trade, notes).tags, [notes]);
  const tags = useMemo(() => tagRows(tagTrades, tagsOf, afterCost, filters.tag), [tagTrades, tagsOf, afterCost, filters.tag]);
  const tagLanes = useMemo<readonly StripLaneDef[]>(
    () => tags.filter((row) => row.agg.n > 0).map((row) => ({
      key: row.key,
      label: row.label,
      toneClass: null,
      has: (trade) => tagsOf(trade).includes(row.key),
    })),
    [tags, tagsOf],
  );

  const handleHover = useCallback((content: WhereTooltipContent, e: MouseEvent<Element>) => {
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

  const dots = (
    <>
      <span><i className="jrn-v2-lg-dot jrn-bg-up" />수익</span>
      <span><i className="jrn-v2-lg-dot jrn-bg-dn" />손실</span>
    </>
  );
  const hitsOf = (host: HitHost) => (hitHost === host ? hits : null);
  const tableHandlers = { onHover: handleHover, onLeave: handleLeave };
  const styleStripProps = {
    lanes: STYLE_LANES,
    rowHeight: STRIP_MARKER_ROW_HEIGHT,
    label: "산 방식별 수익률 분포",
    testId: "journal-chart-strip",
    laneTestId: (key: string) => `journal-strip-style-${key}`,
    activeKey: filters.style === null ? null : String(filters.style),
    onToggle: (key: string) => toggleFilter("style", Number(key)),
  };

  return (
    <section className="jrn-where" data-testid="journal-where-section" aria-label="어디서 벌고 잃었나">
      <div className="jrn-band-head">
        <h2 className="jrn-band-title page-section-title">어디서 벌고 잃었나</h2>
        <span className="jrn-grow" />
        {hasAnyFilter && (
          <button type="button" className="jrn-route-btn" data-testid="journal-where-jump-top" onClick={onScrollTop}>
            {`↑ ${filteredListCount}건 보기`}
          </button>
        )}
      </div>
      <p className="jrn-where-sub">줄을 누르면 그 매매만 남고, 목록과 아래 분석도 함께 바뀝니다.</p>

      <JournalWherePart
        id="time"
        title="언제 벌고 잃었나"
        conclusion={timeConclusion}
        hits={hitsOf("time")}
        table={
          <WhereTable
            rows={timeRows(tradesExcept("slot"), afterCost)}
            selected={filters.slot}
            rowTestId={(key) => `journal-time-row-${key}`}
            onToggle={(key) => toggleFilter("slot", key)}
            {...tableHandlers}
          />
        }
        views={{
          label: "매매시간 차트",
          value: timeTab,
          options: [{ value: "ribbon", label: "시각순 누적" }, { value: "matrix", label: "산 시각과 판 시각" }],
          onChange: handleTimeTabChange,
        }}
        plotRef={timePlotRef}
        plot={
          timeTrades.length === 0 ? null : timeTab === "ribbon" ? (
            <TimeRibbonChart
              trades={timeTrades}
              afterCost={afterCost}
              width={timeWidth}
              activeSlot={filters.slot}
              onToggleSlot={(slot) => toggleFilter("slot", slot)}
              {...tableHandlers}
            />
          ) : (
            <TimeMatrixChart
              trades={timeTrades}
              afterCost={afterCost}
              width={timeWidth}
              activeMatrixCell={filters.matrixCell}
              onToggleMatrixCell={(key) => toggleFilter("matrixCell", key)}
              {...tableHandlers}
            />
          )
        }
        legend={
          <>
            {dots}
            {timeTab === "ribbon" ? (
              <>
                <span><i className="jrn-v2-lg-tk" />체결 1건</span>
                <span className="jrn-mute">장 초반 30분과 동시호가는 넓게 그립니다</span>
              </>
            ) : (
              <>
                <span className="jrn-mute">칸 숫자는 거래 수, 색이 진할수록 금액이 큽니다</span>
                <span className="jrn-mute">옅은 칸은 산 시각보다 앞서 팔 수 없어 비어 있습니다</span>
              </>
            )}
          </>
        }
      />

      <JournalWherePart
        id="style"
        title="어떤 방식으로 벌고 잃었나"
        conclusion={styleConclusion}
        hits={hitsOf("style")}
        note={
          isSmallStyleSample && styleTrades.length > 0 ? (
            <span className="jrn-v2-thin-pill" data-testid="journal-where-style-auto-note">
              {`매매가 ${STYLE_QUAD_MIN_TRADES}건보다 적어 한 건씩 보입니다`}
            </span>
          ) : null
        }
        table={
          <WhereTable
            rows={styleRows(styleTrades, afterCost)}
            selected={filters.style as 0 | 1 | 2 | null}
            rowTestId={(key) => `journal-style-card-${key}`}
            onToggle={(key) => toggleFilter("style", key)}
            {...tableHandlers}
          />
        }
        views={{
          label: "진입방식 차트",
          value: activeStyleTab,
          options: [{ value: "quad", label: "승률과 손익비" }, { value: "strip", label: "한 건씩" }],
          onChange: handleStyleTabChange,
        }}
        plotRef={stylePlotRef}
        plot={
          styleTrades.length === 0 ? null : activeStyleTab === "quad" ? (
            <StyleQuadChart
              trades={styleTrades}
              afterCost={afterCost}
              width={styleWidth}
              activeStyle={filters.style}
              onToggleStyle={(styleIdx) => toggleFilter("style", styleIdx)}
              {...tableHandlers}
            />
          ) : (
            <LaneStripChart trades={styleTrades} emptyLabel={emptyLabel} afterCost={afterCost} width={styleWidth} {...styleStripProps} {...tableHandlers} />
          )
        }
        legend={
          activeStyleTab === "quad" ? (
            WHERE_STYLES.map((style) => (
              <span key={style.idx}>
                <i className={`jrn-v2-lg-dot jrn-v2-bg-s${style.idx}`} />
                {style.name} <span className="jrn-mute">{style.sub}</span>
              </span>
            ))
          ) : (
            <>
              {dots}
              <span><i className="jrn-v2-lg-tk jrn-v2-lg-tk-ink" />평균 수익 · 평균 손실</span>
            </>
          )
        }
      />

      <JournalWherePart
        id="hold"
        title="얼마나 들고 있을 때 벌고 잃었나"
        conclusion={holdConclusion}
        hits={hitsOf("hold")}
        table={
          <WhereTable
            rows={holdRows(holdTrades, afterCost)}
            selected={filters.hold}
            rowTestId={(key) => `journal-hold-row-${key}`}
            onToggle={(key) => toggleFilter("hold", key)}
            {...tableHandlers}
          />
        }
        views={{
          label: "보유기간 차트",
          value: holdTab,
          options: [{ value: "mirror", label: "번 돈과 잃은 돈" }, { value: "scatter", label: "한 건씩" }],
          onChange: handleHoldTabChange,
        }}
        plotRef={holdPlotRef}
        plot={
          holdTrades.length === 0 ? null : holdTab === "mirror" ? (
            <HoldMirrorChart
              trades={holdTrades}
              emptyLabel={emptyLabel}
              afterCost={afterCost}
              width={holdWidth}
              activeHold={filters.hold}
              onToggleHold={(holdIdx) => toggleFilter("hold", holdIdx)}
              {...tableHandlers}
            />
          ) : (
            <HoldScatterChart
              trades={holdTrades}
              afterCost={afterCost}
              width={holdWidth}
              activeHold={filters.hold}
              onToggleHold={(holdIdx) => toggleFilter("hold", holdIdx)}
              {...tableHandlers}
            />
          )
        }
        legend={
          <>
            {dots}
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
          </>
        }
      />

      <JournalWherePart
        id="tags"
        title="어떤 태그에서 벌고 잃었나"
        conclusion={buildTagConclusion(tags)}
        hits={hitsOf("tag")}
        table={
          <WhereTable
            rows={tags}
            selected={filters.tag}
            rowTestId={(key) => `journal-tag-row-${key}`}
            onToggle={(key) => toggleFilter("tag", key)}
            {...tableHandlers}
          />
        }
        plotRef={tagPlotRef}
        plot={
          tagLanes.length === 0 ? null : (
            <LaneStripChart
              trades={tagTrades}
              emptyLabel={emptyLabel}
              afterCost={afterCost}
              width={tagWidth}
              lanes={tagLanes}
              rowHeight={TAG_ROW_HEIGHT}
              label="태그별 수익률 분포"
              testId="journal-chart-tags"
              laneTestId={(key) => `journal-strip-tag-${key}`}
              activeKey={filters.tag}
              onToggle={(key) => toggleFilter("tag", key)}
              {...tableHandlers}
            />
          )
        }
        legend={dots}
      />

      <WhereTooltip tip={tip} />
    </section>
  );
}
