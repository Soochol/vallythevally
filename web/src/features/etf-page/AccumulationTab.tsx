import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { type EtfAccumulationWindow, useEtfAccumulation } from "../../api/etf";
import type { EtfAccumulationContributor } from "../../api/generated/EtfAccumulationContributor";
import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import type { EtfAccumulationStyle } from "../../api/generated/EtfAccumulationStyle";
import type { EtfChangeKind } from "../../api/generated/EtfChangeKind";
import { useSendSymbol } from "../pages/sendSymbol";
import { Badge, type BadgeTone } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { ControlBar } from "./ControlBar";
import { ConvictionRadar } from "./ConvictionRadar";
import { Failure, Loading, Notice } from "./EtfStates";
import { HelpTip } from "./HelpTip";
import { MaLegend, MaMarks } from "./HoldingsTable";
import { type KpiCell, KpiStrip } from "./KpiStrip";
import { SortHeader } from "./SortHeader";
import {
  type AccumulationCondition,
  filterAccumulationRows,
  formatAccumulationPeriod,
  formatMedianRealChange,
  formatPercent,
  formatRealChange,
  maAlignedCount,
  radarSummary,
} from "./etfModel";
import {
  DEFAULT_ACCUMULATION_STATE,
  type AccumulationUrlState,
  type AccumulationWindowOption,
} from "./etfUrlState";
import {
  type RadarBrushDomain,
  computeRadarDomain,
  isRowInDomain,
  rowEtfCount,
} from "./radarLayout";
import { type SortState, nextSort, sortRows } from "./tableSort";

const DIRECTION_CHOICES: readonly SegmentedOption<EtfAccumulationDirection>[] = [
  { value: "buy", label: "동시 매수" },
  { value: "sell", label: "동시 매도" },
];

const WINDOW_CHOICES: readonly SegmentedOption<AccumulationWindowOption>[] = [
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

const STYLE_CHOICES: readonly SegmentedOption<EtfAccumulationStyle>[] = [
  { value: "active", label: "액티브만" },
  { value: "all", label: "전체" },
];

interface DirectionCopy {
  chips: readonly { value: AccumulationCondition; label: string }[];
  kpiLabel: string;
  kpiTotal: string;
  kpiEdge: string;
  kpiTop: string;
  kpiTopUnit: string;
  kpiTrend: string;
  kpiTrendSub: string;
  radarLegend: readonly { tone: string; label: string }[];
  radarZoneLabel: string;
  radarNullTick: string;
  tableLabel: string;
  tableSectionLabel: string;
  tableHeading: string;
  countHeader: string;
  countAriaVerb: string;
  edgeLabel: string;
  expandVerb: string;
  contribRegionVerb: string;
  helpLabel: string;
  helpText: string;
  loadingLabel: string;
  failureWhat: string;
  emptyTitle: string;
}

const DIRECTION_COPY: Record<EtfAccumulationDirection, DirectionCopy> = {
  buy: {
    chips: [
      { value: "added", label: "신규 편입 포함" },
      { value: "aligned", label: "이평선 정배열 3▲" },
      { value: "multi", label: "3개+ 동시 매집" },
      { value: "surge", label: "비중 급증 +15%↑" },
    ],
    kpiLabel: "동시 매집 요약",
    kpiTotal: "동시 매집 종목",
    kpiEdge: "신규 편입 발생",
    kpiTop: "최다 컨센서스",
    kpiTopUnit: "개 ETF 동시 매수",
    kpiTrend: "이평선 정배열 일치",
    kpiTrendSub: "3▲ 정배열",
    radarLegend: [
      { tone: "added", label: "신규 편입 포함" },
      { tone: "aligned", label: "이평 정배열 3▲" },
      { tone: "normal", label: "일반 매집" },
    ],
    radarZoneLabel: "고확신 구간 (3개+ · +15%↑)",
    radarNullTick: "신규편입",
    tableLabel: "동시 매집 종목 표",
    tableSectionLabel: "동시 매집 종목",
    tableHeading: "동시 매집 순위",
    countHeader: "매수 ETF",
    countAriaVerb: "매수",
    edgeLabel: "신규",
    expandVerb: "매집",
    contribRegionVerb: "매집",
    helpLabel: "동시 매집 설명",
    helpText:
      "공통 배율로 CU 크기 변화를 제거한 뒤 기간 내 신규 편입하거나 수량을 1% 넘게 늘린 ETF 수를 종목별로 집계합니다. 공시된 바스켓의 차이이며 실제 체결 내역이 아닙니다.",
    loadingLabel: "동시 매집 종목을 불러오는 중입니다",
    failureWhat: "동시 매집",
    emptyTitle: "이 기간에 동시 매집 종목이 없습니다",
  },
  sell: {
    chips: [
      { value: "added", label: "편출 포함" },
      { value: "aligned", label: "이평선 역배열 0▲" },
      { value: "multi", label: "3개+ 동시 매도" },
      { value: "surge", label: "비중 급감 -15%↓" },
    ],
    kpiLabel: "동시 매도 요약",
    kpiTotal: "동시 매도 종목",
    kpiEdge: "전량 편출 발생",
    kpiTop: "최다 이탈 종목",
    kpiTopUnit: "개 ETF 동시 매도",
    kpiTrend: "이평선 역배열 일치",
    kpiTrendSub: "0▲ 역배열",
    radarLegend: [
      { tone: "removed", label: "전량 편출 포함" },
      { tone: "inverse", label: "이평 역배열 0▲" },
      { tone: "normal", label: "일반 매도" },
    ],
    radarZoneLabel: "집중 이탈 구간 (3개+ · -15%↓)",
    radarNullTick: "전량편출",
    tableLabel: "동시 매도 종목 표",
    tableSectionLabel: "동시 매도 종목",
    tableHeading: "동시 매도 순위",
    countHeader: "매도 ETF",
    countAriaVerb: "매도",
    edgeLabel: "편출",
    expandVerb: "매도",
    contribRegionVerb: "매도",
    helpLabel: "동시 매도 설명",
    helpText:
      "공통 배율로 CU 크기 변화를 제거한 뒤 기간 내 전량 편출하거나 수량을 1% 넘게 줄인 ETF 수를 종목별로 집계합니다. 공시된 바스켓의 차이이며 실제 체결 내역이 아닙니다.",
    loadingLabel: "동시 매도 종목을 불러오는 중입니다",
    failureWhat: "동시 매도",
    emptyTitle: "이 기간에 동시 매도 종목이 없습니다",
  },
};

const CONTRIBUTOR_BADGE: Record<EtfChangeKind, { tone: BadgeTone; label: string }> = {
  added: { tone: "accent", label: "편입" },
  increased: { tone: "up", label: "늘림" },
  removed: { tone: "warning", label: "편출" },
  decreased: { tone: "down", label: "줄임" },
  unchanged: { tone: "neutral", label: "유지" },
};

const toWindow = (value: AccumulationWindowOption): EtfAccumulationWindow => (value === "20" ? 20 : 5);

interface AccumulationTabProps {
  state: AccumulationUrlState;
  onChange: (next: AccumulationUrlState) => void;
  onOpenFund: (code: string) => void;
  onOpenReverse: (code: string) => void;
}

function RadarKpiStrip({
  rows,
  direction,
}: {
  rows: readonly EtfAccumulationRow[];
  direction: EtfAccumulationDirection;
}) {
  const copy = DIRECTION_COPY[direction];
  const summary = useMemo(() => radarSummary(rows, direction), [rows, direction]);
  const trendPct = summary.total === 0 ? 0 : Math.round((summary.trendStocks / summary.total) * 100);
  const cells: readonly KpiCell[] = [
    { label: copy.kpiTotal, value: `${summary.total}종목` },
    { label: copy.kpiEdge, value: `${summary.edgeStocks}종목` },
    {
      label: copy.kpiTop,
      value: summary.topRow ? summary.topRow.name : "-",
      sub: summary.topRow ? `${rowEtfCount(summary.topRow, direction)}${copy.kpiTopUnit}` : undefined,
    },
    {
      label: copy.kpiTrend,
      value: `${summary.trendStocks}종목`,
      sub: `${copy.kpiTrendSub} ${trendPct}%`,
    },
  ];
  return <KpiStrip label={copy.kpiLabel} cells={cells} />;
}

function ContributorsSection({
  id,
  row,
  direction,
  onOpenFund,
  onSendStock,
  onOpenReverse,
}: {
  id: string;
  row: EtfAccumulationRow;
  direction: EtfAccumulationDirection;
  onOpenFund: (code: string) => void;
  onSendStock: (row: EtfAccumulationRow) => void;
  onOpenReverse: (code: string) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const copy = DIRECTION_COPY[direction];
  const contributors = row.contributors;
  const weightOf = (item: EtfAccumulationContributor) =>
    item.kind === "removed" ? item.beforeWeightBps : item.afterWeightBps;
  const maxWeight = Math.max(100, ...contributors.map((item) => weightOf(item) ?? 0));

  useEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const target = node.querySelector<HTMLElement>(".etf-acc-contrib-item") ?? node;
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }, [row.code]);

  return (
    <section
      ref={ref}
      id={id}
      className="etf-card etf-acc-detail"
      role="region"
      aria-label={`${row.name} ${copy.contribRegionVerb} ETF 목록`}
      data-detail-for={row.code}
    >
      <div className="etf-card-head">
        <h3>
          {row.name} {copy.contribRegionVerb} ETF 목록 · {contributors.length}개
        </h3>
        <div className="etf-entity-actions">
          <button type="button" className="btn btn-sm" onClick={() => onSendStock(row)}>
            차트로 보내기
          </button>
          <button type="button" className="btn btn-sm" onClick={() => onOpenReverse(row.code)}>
            역추적
          </button>
        </div>
      </div>
      <div className="etf-acc-contrib">
        <ul className="etf-acc-contrib-list">
          {contributors.map((contributor) => {
            const badge = CONTRIBUTOR_BADGE[contributor.kind];
            const weightBps = weightOf(contributor);
            const changeDirection =
              contributor.kind === "increased" ? "up" : contributor.kind === "decreased" ? "down" : "flat";
            const weightLabel =
              contributor.kind === "removed"
                ? contributor.beforeWeightBps !== null
                  ? `이전 ${formatPercent(contributor.beforeWeightBps)}`
                  : "-"
                : contributor.afterWeightBps !== null
                  ? formatPercent(contributor.afterWeightBps)
                  : "-";
            return (
              <li key={contributor.fundCode} className="etf-acc-contrib-item">
                <div className="etf-acc-contrib-top">
                  <button
                    type="button"
                    className="etf-acc-fund-link"
                    data-fund-code={contributor.fundCode}
                    aria-label={`${contributor.fundName} 구성 보기`}
                    onClick={() => onOpenFund(contributor.fundCode)}
                  >
                    <span className="etf-acc-fund-name">{contributor.fundName}</span>
                    <span className="etf-row-code">{contributor.fundCode}</span>
                  </button>
                  <Badge tone={badge.tone}>{badge.label}</Badge>
                </div>
                <div className="etf-acc-contrib-meta">
                  <Badge tone={contributor.style === "active" ? "accent" : "neutral"}>
                    {contributor.style === "active" ? "액티브" : "패시브"}
                  </Badge>
                  <span className="etf-num etf-acc-contrib-change" data-direction={changeDirection}>
                    {contributor.realChange === null ? "-" : formatRealChange(contributor.realChange)}
                  </span>
                  <span className="etf-num etf-acc-contrib-weight">{weightLabel}</span>
                </div>
                <div className="etf-acc-contrib-bar" aria-hidden="true">
                  <i
                    data-direction={direction}
                    style={{
                      width: `${Math.min(100, Math.round(((weightBps ?? 0) / maxWeight) * 100))}%`,
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function AccumulationRows({
  rows,
  direction,
  expanded,
  contribId,
  sort,
  onSort,
  onSelect,
  onToggle,
  onSendStock,
  onOpenReverse,
}: {
  rows: readonly EtfAccumulationRow[];
  direction: EtfAccumulationDirection;
  expanded: string | null;
  contribId: string;
  sort: SortState | null;
  onSort: (key: string) => void;
  onSelect: (code: string) => void;
  onToggle: (code: string) => void;
  onSendStock: (row: EtfAccumulationRow) => void;
  onOpenReverse: (code: string) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const pendingFocusCodeRef = useRef<string | null>(null);
  const copy = DIRECTION_COPY[direction];
  const sorted = useMemo(
    () =>
      sortRows(rows, sort, {
        name: (row) => row.name,
        count: (row) => rowEtfCount(row, direction),
        change: (row) => row.medianRealChange,
        ma: (row) => maAlignedCount(row.ma),
      }),
    [rows, sort, direction],
  );

  const scrollRowIntoScroller = (code: string) => {
    const scroller = scrollerRef.current;
    const rowNode = rowRefs.current.get(code);
    if (scroller === null || rowNode === undefined) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const rowRect = rowNode.getBoundingClientRect();
    const theadHeight = theadRef.current?.getBoundingClientRect().height ?? 0;
    const visibleTop = scrollerRect.top + scroller.clientTop + theadHeight;
    const visibleBottom = scrollerRect.top + scroller.clientTop + scroller.clientHeight;
    if (rowRect.top < visibleTop) {
      scroller.scrollTop -= visibleTop - rowRect.top;
    } else if (rowRect.bottom > visibleBottom) {
      scroller.scrollTop += rowRect.bottom - visibleBottom;
    }
  };

  const focusRowName = (code: string) => {
    rowRefs.current.get(code)?.querySelector<HTMLButtonElement>(".etf-row-name")?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (expanded === null) return;
    scrollRowIntoScroller(expanded);
    if (pendingFocusCodeRef.current === expanded) {
      pendingFocusCodeRef.current = null;
      focusRowName(expanded);
    }
  }, [expanded, sorted]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || sorted.length === 0) return;
    const currentIndex = sorted.findIndex((row) => row.code === expanded);
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = Math.min(sorted.length - 1, currentIndex + 1);
    else if (event.key === "ArrowUp") nextIndex = Math.max(0, currentIndex - 1);
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = sorted.length - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    const nextCode = sorted[nextIndex]!.code;
    if (nextCode === expanded) {
      scrollRowIntoScroller(nextCode);
      focusRowName(nextCode);
      return;
    }
    pendingFocusCodeRef.current = nextCode;
    onSelect(nextCode);
  };

  return (
    <div
      ref={scrollerRef}
      className="etf-acc-scroll"
      role="region"
      aria-label={`${copy.tableHeading} ${sorted.length}종목`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <table className="etf-table" aria-label={copy.tableLabel}>
        <thead ref={theadRef}>
          <tr>
            <th scope="col" className="etf-num">순위</th>
            <SortHeader columnKey="name" label="종목" sort={sort} onSort={onSort} />
            <SortHeader columnKey="count" label={copy.countHeader} sort={sort} onSort={onSort} numeric />
            <SortHeader columnKey="change" label="중앙 실질 증감" sort={sort} onSort={onSort} numeric />
            <SortHeader columnKey="ma" label="이평선 20·60·120" sort={sort} onSort={onSort} hide="s" className="etf-ma-head" />
            <th scope="col" className="etf-num">동작</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, index) => {
            const isOpen = expanded === row.code;
            const isTabStop = isOpen || (expanded === null && index === 0);
            const changeDirection =
              row.medianRealChange === null
                ? "flat"
                : row.medianRealChange > 0
                  ? "up"
                  : row.medianRealChange < 0
                    ? "down"
                    : "flat";
            return (
              <tr
                key={row.code}
                ref={(node) => {
                  if (node === null) rowRefs.current.delete(row.code);
                  else rowRefs.current.set(row.code, node);
                }}
                data-code={row.code}
                data-expanded={isOpen ? "true" : "false"}
                aria-expanded={isOpen}
                aria-controls={isOpen ? contribId : undefined}
                onClick={() => {
                  if (!isOpen) pendingFocusCodeRef.current = row.code;
                  onToggle(row.code);
                }}
              >
                <td className="etf-num etf-rank">{index + 1}</td>
                <td className="etf-acc-stock-td">
                  <span className="etf-acc-stock-cell">
                    <button
                      type="button"
                      className="etf-row-name"
                      tabIndex={isTabStop ? 0 : -1}
                      aria-expanded={isOpen}
                      aria-controls={isOpen ? contribId : undefined}
                      aria-label={`${row.name} ${copy.expandVerb} ETF 펼치기`}
                    >
                      {row.name}
                    </button>
                    <span className="etf-row-code">{row.code}</span>
                  </span>
                </td>
                <td className="etf-num">
                  <span className="etf-acc-count">{rowEtfCount(row, direction)}개</span>
                  {direction === "buy" && row.addedEtfCount > 0 && (
                    <span className="etf-acc-added">신규 {row.addedEtfCount}</span>
                  )}
                  {direction === "sell" && row.removedEtfCount > 0 && (
                    <span className="etf-acc-removed">편출 {row.removedEtfCount}</span>
                  )}
                </td>
                <td className="etf-num" data-direction={changeDirection}>
                  {formatMedianRealChange(row.medianRealChange)}
                </td>
                <td className="etf-ma-cell etf-hide-s">
                  <MaMarks ma={row.ma} />
                </td>
                <td className="etf-num">
                  <span className="etf-row-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      tabIndex={isOpen ? 0 : -1}
                      aria-label={`${row.name} 연동 차트로 보내기`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onSendStock(row);
                      }}
                    >
                      차트
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      tabIndex={isOpen ? 0 : -1}
                      aria-label={`${row.name} 역추적`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenReverse(row.code);
                      }}
                    >
                      역추적
                    </button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function AccumulationTab({ state, onChange, onOpenFund, onOpenReverse }: AccumulationTabProps) {
  const { direction, window: windowOption, scope: style, filters, selected: expanded, order, limit, scale, zoom } = state;
  const [brush, setBrush] = useState<RadarBrushDomain | null>(null);
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const contribId = useId();
  const send = useSendSymbol();
  const query = useEtfAccumulation(toWindow(windowOption), style, direction);

  const copy = DIRECTION_COPY[direction];
  const data = query.data ?? null;
  const period = data === null ? null : formatAccumulationPeriod(data.fromDate, data.toDate, data.collectedDays);
  const conditions = useMemo(() => new Set<AccumulationCondition>(filters), [filters]);
  const filteredRows = useMemo(
    () => (data === null ? [] : filterAccumulationRows(data.rows, conditions, direction)),
    [data, conditions, direction],
  );
  const isZoomed = brush !== null || zoom !== "all";
  const radarDomain = useMemo(
    () => computeRadarDomain(filteredRows, direction, zoom, brush),
    [filteredRows, direction, zoom, brush],
  );
  const zoomedRows = useMemo(
    () => (isZoomed ? filteredRows.filter((row) => isRowInDomain(row, direction, radarDomain)) : filteredRows),
    [filteredRows, isZoomed, direction, radarDomain],
  );
  const selectedRow = filteredRows.find((row) => row.code === expanded) ?? null;
  const activeExpanded = selectedRow?.code ?? null;
  const hasNonDefault =
    direction !== "buy" ||
    windowOption !== "5" ||
    style !== "active" ||
    filters.length > 0 ||
    order !== null ||
    limit !== "20" ||
    scale !== "log" ||
    zoom !== "all" ||
    brush !== null;

  const toggleCondition = (key: AccumulationCondition, pressed: boolean) => {
    const next = pressed ? [...filters, key] : filters.filter((item) => item !== key);
    setBrush(null);
    setHoveredCode(null);
    onChange({ ...state, filters: next, selected: null });
  };

  const resetZoom = () => {
    setBrush(null);
    setHoveredCode(null);
    if (zoom !== "all") onChange({ ...state, zoom: "all" });
  };

  return (
    <>
      <ControlBar
        label="동시 매집 조건"
        meta={
          <>
            <span role="status">
              {period ?? (data === null ? "" : `수집일 ${data.collectedDays}일`)}
              {data?.maAsOf !== null && data?.maAsOf !== undefined ? ` · 이평 ${data.maAsOf}` : ""}
            </span>
            <HelpTip label={copy.helpLabel} text={copy.helpText} />
          </>
        }
        below={
          data !== null &&
          data.rows.length > 0 && (
            <div className="etf-chip-row" role="group" aria-label="동시 매집 필터">
              {copy.chips.map((option) => (
                <Chip
                  key={option.value}
                  pressed={conditions.has(option.value)}
                  onPressedChange={(pressed) => toggleCondition(option.value, pressed)}
                >
                  {option.label}
                </Chip>
              ))}
              {hasNonDefault && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setBrush(null);
                    setHoveredCode(null);
                    onChange(DEFAULT_ACCUMULATION_STATE);
                  }}
                >
                  초기화
                </button>
              )}
            </div>
          )
        }
      >
        <Segmented
          label="매집 방향"
          mode="pressed"
          size="sm"
          className="etf-seg-inline"
          options={DIRECTION_CHOICES}
          value={direction}
          onChange={(next) => {
            if (next === direction) return;
            setBrush(null);
            setHoveredCode(null);
            onChange({ ...state, direction: next, filters: [], selected: null, zoom: "all" });
          }}
        />
        <span className="etf-controls-sep" aria-hidden="true" />
        <Segmented
          label="집계 기간"
          mode="pressed"
          size="sm"
          className="etf-seg-inline"
          options={WINDOW_CHOICES}
          value={windowOption}
          onChange={(next) => {
            if (next === windowOption) return;
            setBrush(null);
            setHoveredCode(null);
            onChange({ ...state, window: next, selected: null });
          }}
        />
        <span className="etf-controls-sep" aria-hidden="true" />
        <Segmented
          label="대상 ETF"
          mode="pressed"
          size="sm"
          className="etf-seg-inline"
          options={STYLE_CHOICES}
          value={style}
          onChange={(next) => {
            if (next === style) return;
            setBrush(null);
            setHoveredCode(null);
            onChange({ ...state, scope: next, selected: null });
          }}
        />
      </ControlBar>
      {query.isPending ? (
        <Loading label={copy.loadingLabel} />
      ) : query.isError ? (
        <Failure what={copy.failureWhat} retry={() => void query.refetch()} />
      ) : query.data.fromDate === null || query.data.toDate === null ? (
        <Notice title="수집일이 2일 이상 쌓이면 집계됩니다">
          {query.data.collectedDays === 0 ? "아직 수집한 날짜가 없습니다" : `현재 수집일 ${query.data.collectedDays}일`}
        </Notice>
      ) : query.data.rows.length === 0 ? (
        <Notice title={copy.emptyTitle}>기간이나 대상 ETF 조건을 바꿔 보세요</Notice>
      ) : (
        <>
          <RadarKpiStrip rows={query.data.rows} direction={direction} />
          <div
            className="etf-acc-split etf-card-wide"
            data-empty={filteredRows.length === 0 ? "true" : undefined}
            data-has-detail={selectedRow !== null ? "true" : undefined}
          >
            <section className="etf-card etf-acc-table" aria-label={copy.tableSectionLabel}>
              <div className="etf-card-head">
                <h3>
                  {copy.tableHeading} ·{" "}
                  {zoomedRows.length === filteredRows.length
                    ? `${filteredRows.length}종목`
                    : `${zoomedRows.length} / ${filteredRows.length}종목`}
                </h3>
                {zoomedRows.length > 0 && (
                  <div className="etf-acc-head-right">
                    <MaLegend />
                    <span className="etf-table-hint etf-acc-hint">↑↓로 고르면 아래에 ETF 목록</span>
                  </div>
                )}
              </div>
              {filteredRows.length === 0 ? (
                <Notice title="선택한 조건에 맞는 종목이 없습니다" wide={false}>
                  다른 필터를 선택해 보세요
                </Notice>
              ) : zoomedRows.length === 0 ? (
                <Notice title="선택한 구간에 맞는 종목이 없습니다" wide={false}>
                  <button type="button" className="btn btn-sm" onClick={resetZoom}>
                    구간 리셋
                  </button>
                </Notice>
              ) : (
                <AccumulationRows
                  rows={zoomedRows}
                  direction={direction}
                  expanded={activeExpanded}
                  contribId={contribId}
                  sort={order}
                  onSort={(key) => onChange({ ...state, order: nextSort(order, key) })}
                  onSelect={(code) => {
                    if (activeExpanded !== code) onChange({ ...state, selected: code });
                  }}
                  onToggle={(code) => onChange({ ...state, selected: activeExpanded === code ? null : code })}
                  onSendStock={(row) => send({ code: row.code, name: row.name })}
                  onOpenReverse={onOpenReverse}
                />
              )}
            </section>
            {selectedRow !== null && (
              <ContributorsSection
                id={contribId}
                row={selectedRow}
                direction={direction}
                onOpenFund={onOpenFund}
                onSendStock={(row) => send({ code: row.code, name: row.name })}
                onOpenReverse={onOpenReverse}
              />
            )}
            {filteredRows.length > 0 && (
              <ConvictionRadar
                rows={filteredRows}
                direction={direction}
                limit={limit}
                scale={scale}
                zoom={zoom}
                brush={brush}
                selected={activeExpanded}
                hovered={hoveredCode}
                legend={copy.radarLegend}
                zoneLabel={copy.radarZoneLabel}
                nullLabel={copy.radarNullTick}
                verb={copy.countAriaVerb}
                edgeLabel={copy.edgeLabel}
                countHeader={copy.countHeader}
                onLimitChange={(next) => onChange({ ...state, limit: next })}
                onScaleChange={(next) => onChange({ ...state, scale: next })}
                onZoomChange={(next) => {
                  setBrush(null);
                  setHoveredCode(null);
                  onChange({ ...state, zoom: next });
                }}
                onBrushChange={(next) => {
                  setBrush(next);
                  setHoveredCode(null);
                }}
                onResetZoom={resetZoom}
                onHoverChange={setHoveredCode}
                onSelect={(code) => onChange({ ...state, selected: activeExpanded === code ? null : code })}
              />
            )}
          </div>
        </>
      )}
    </>
  );
}
