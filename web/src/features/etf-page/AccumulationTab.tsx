import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { type EtfAccumulationWindow, useEtfAccumulation } from "../../api/etf";
import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import type { EtfAccumulationStyle } from "../../api/generated/EtfAccumulationStyle";
import type { EtfChangeKind } from "../../api/generated/EtfChangeKind";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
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
  netWeightDeltaBps,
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
  rowEdgeCount,
  rowEtfCount,
  rowMagnitude,
  rowRadarTone,
} from "./radarLayout";
import { type SortState, nextSort, sortRows } from "./tableSort";
import { TableHead } from "../ui/ColHead";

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

function TopConvictionStrip({
  rows,
  direction,
  expanded,
  hovered,
  onToggle,
  onHoverChange,
}: {
  rows: readonly EtfAccumulationRow[];
  direction: EtfAccumulationDirection;
  expanded: string | null;
  hovered: string | null;
  onToggle: (code: string) => void;
  onHoverChange: (code: string | null) => void;
}) {
  const copy = DIRECTION_COPY[direction];
  const top5 = rows.slice(0, 5);
  if (top5.length === 0) return null;

  return (
    <div className="etf-acc-spot etf-card-wide" role="group" aria-label="핵심 컨빅션 Top 5">
      {top5.map((row, index) => {
        const count = rowEtfCount(row, direction);
        const edge = rowEdgeCount(row, direction);
        const selected = expanded === row.code;
        const isHovered = hovered === row.code;
        return (
          <button
            key={row.code}
            type="button"
            className="etf-acc-spot-card"
            data-code={row.code}
            data-hovered={isHovered ? "true" : undefined}
            aria-pressed={selected}
            onClick={() => onToggle(row.code)}
            onMouseEnter={() => onHoverChange(row.code)}
            onMouseLeave={() => onHoverChange(null)}
          >
            <span className="etf-acc-spot-top">
              <span className="etf-acc-spot-rank">핵심 컨빅션 {index + 1}</span>
              {edge > 0 && (
                <span className={direction === "sell" ? "etf-acc-removed" : "etf-acc-added"}>
                  {copy.edgeLabel} {edge}
                </span>
              )}
            </span>
            <span className="etf-acc-spot-name">{row.name}</span>
            <span className="etf-acc-spot-metric">
              <strong className="etf-num">
                {count}
                <small>개 ETF</small>
              </strong>
              <span className="etf-num etf-acc-spot-change" data-direction={direction === "buy" ? "up" : "down"}>
                {row.medianRealChange === null ? copy.radarNullTick : formatMedianRealChange(row.medianRealChange)}
              </span>
            </span>
            {row.contributors.length > 0 && (
              <span className="etf-acc-spot-strip" aria-hidden="true">
                {row.contributors.slice(0, 12).map((contributor) => (
                  <i key={contributor.fundCode} data-kind={contributor.kind} />
                ))}
              </span>
            )}
            <span className="etf-acc-spot-sub">
              <MaMarks ma={row.ma} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ContributorsSection({
  id,
  row,
  direction,
  onClose,
  onOpenFund,
  onSendStock,
  onOpenReverse,
}: {
  id: string;
  row: EtfAccumulationRow | null;
  direction: EtfAccumulationDirection;
  onClose: () => void;
  onOpenFund: (code: string) => void;
  onSendStock: (row: EtfAccumulationRow) => void;
  onOpenReverse: (code: string) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const copy = DIRECTION_COPY[direction];

  useEffect(() => {
    if (row === null) return;
    const node = ref.current;
    if (node === null) return;
    const target = node.querySelector<HTMLElement>(".etf-acc-contrib-item") ?? node;
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }, [row?.code]);

  if (row === null) {
    return (
      <section className="etf-card etf-acc-detail" data-empty="true" aria-label="참여 ETF 인스펙터">
        <div className="etf-card-head">
          <h3>참여 ETF 인스펙터</h3>
        </div>
        <p className="etf-acc-insp-empty">
          버블이나 순위표 행을 고르면 참여 ETF와 비중 변화가 여기에 고정됩니다
        </p>
      </section>
    );
  }

  const contributors = row.contributors;
  const count = rowEtfCount(row, direction);
  const edge = rowEdgeCount(row, direction);
  const adjustCount = Math.max(0, count - edge);
  const netDelta = netWeightDeltaBps(contributors);
  const maxWeight = Math.max(
    100,
    ...contributors.map((item) => Math.max(item.beforeWeightBps ?? 0, item.afterWeightBps ?? 0)),
  );
  const formatWeight = (bps: number | null) => (bps === null ? "-" : formatPercent(bps));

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
          {row.name} {copy.contribRegionVerb} ETF · {contributors.length}개
        </h3>
        <button type="button" className="btn btn-sm" aria-label="선택 해제" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="etf-acc-insp-body">
        <div className="etf-acc-insp-head">
          <strong>{row.name}</strong>
          <span className="etf-row-code">{row.code}</span>
        </div>
        <dl className="etf-acc-insp-stats">
          <div>
            <dt>{copy.countHeader}</dt>
            <dd className="etf-num">
              {count}개
              <small>
                {copy.edgeLabel} {edge} · {direction === "buy" ? "늘림" : "줄임"} {adjustCount}
              </small>
            </dd>
          </div>
          <div>
            <dt>중앙 실질 증감</dt>
            <dd className="etf-num" data-direction={direction === "buy" ? "up" : "down"}>
              {row.medianRealChange === null ? copy.radarNullTick : formatMedianRealChange(row.medianRealChange)}
            </dd>
          </div>
          <div>
            <dt>비중 순증 합계</dt>
            <dd className="etf-num" data-direction={netDelta > 0 ? "up" : netDelta < 0 ? "down" : "flat"}>
              {netDelta >= 0 ? "+" : ""}
              {(netDelta / 100).toFixed(2)}%p
              <small>ETF {contributors.length}개</small>
            </dd>
          </div>
          <div>
            <dt>이평선 20·60·120</dt>
            <dd>
              <MaMarks ma={row.ma} />
            </dd>
          </div>
        </dl>
        <div className="etf-acc-contrib">
          <ul className="etf-acc-contrib-list">
            {contributors.map((contributor) => {
              const badge = CONTRIBUTOR_BADGE[contributor.kind];
              const weightBps = contributor.kind === "removed" ? contributor.beforeWeightBps : contributor.afterWeightBps;
              const changeDirection =
                contributor.kind === "increased" ? "up" : contributor.kind === "decreased" ? "down" : "flat";
              const barPct = Math.min(100, Math.round(((weightBps ?? 0) / maxWeight) * 100));
              const beforePct =
                contributor.beforeWeightBps !== null && contributor.kind !== "removed"
                  ? Math.min(100, Math.round((contributor.beforeWeightBps / maxWeight) * 100))
                  : null;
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
                    <span className="etf-num etf-acc-contrib-weight">
                      {formatWeight(contributor.beforeWeightBps)} → {formatWeight(contributor.afterWeightBps)}
                    </span>
                  </div>
                  <div className="etf-acc-contrib-bar" aria-hidden="true">
                    <i data-direction={direction} style={{ width: `${barPct}%` }} />
                    {beforePct !== null && (
                      <u className="etf-acc-contrib-before" style={{ left: `${beforePct}%` }} />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="etf-entity-actions etf-acc-insp-actions">
          <button type="button" className="btn btn-sm" onClick={() => onSendStock(row)}>
            차트로 보내기
          </button>
          <button type="button" className="btn btn-sm" onClick={() => onOpenReverse(row.code)}>
            역추적
          </button>
        </div>
      </div>
    </section>
  );
}

function AccumulationRows({
  rows,
  direction,
  expanded,
  hovered,
  bubbleCodes,
  maxCount,
  maxMagLog,
  contribId,
  sort,
  onSort,
  onSelect,
  onToggle,
  onHoverChange,
  onSendStock,
  onOpenReverse,
}: {
  rows: readonly EtfAccumulationRow[];
  direction: EtfAccumulationDirection;
  expanded: string | null;
  hovered: string | null;
  bubbleCodes: ReadonlySet<string>;
  maxCount: number;
  maxMagLog: number;
  contribId: string;
  sort: SortState | null;
  onSort: (key: string) => void;
  onSelect: (code: string) => void;
  onToggle: (code: string) => void;
  onHoverChange: (code: string | null) => void;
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
        <TableHead data-surface="page" ref={theadRef}>
          <tr>
            <th scope="col" className="etf-num">#</th>
            <SortHeader columnKey="name" label="종목" sort={sort} onSort={onSort} />
            <SortHeader columnKey="count" label={copy.countHeader} sort={sort} onSort={onSort} numeric />
            <SortHeader columnKey="change" label="중앙 실질 증감" sort={sort} onSort={onSort} numeric />
            <SortHeader columnKey="ma" label="이평선 20·60·120" sort={sort} onSort={onSort} hide="s" className="etf-ma-head" />
            <th scope="col" className="etf-num etf-acc-col-act">동작</th>
          </tr>
        </TableHead>
        <tbody onMouseLeave={() => onHoverChange(null)}>
          {sorted.map((row, index) => {
            const isOpen = expanded === row.code;
            const isHovered = hovered === row.code;
            const inRadarBubble = bubbleCodes.has(row.code);
            const isTabStop = isOpen || (expanded === null && index === 0);
            const count = rowEtfCount(row, direction);
            const mag = rowMagnitude(row, direction);
            const changeDirection =
              row.medianRealChange === null
                ? "flat"
                : row.medianRealChange > 0
                  ? "up"
                  : row.medianRealChange < 0
                    ? "down"
                    : "flat";
            const countBarPct = Math.min(100, Math.round((count / Math.max(1, maxCount)) * 100));
            const changeBarPct =
              mag !== null && maxMagLog > 0
                ? Math.min(100, Math.round((Math.log1p(9 * mag) / maxMagLog) * 100))
                : 0;
            return (
              <tr
                key={row.code}
                ref={(node) => {
                  if (node === null) rowRefs.current.delete(row.code);
                  else rowRefs.current.set(row.code, node);
                }}
                data-code={row.code}
                data-expanded={isOpen ? "true" : "false"}
                data-hovered={isHovered ? "true" : undefined}
                aria-expanded={isOpen}
                aria-controls={isOpen ? contribId : undefined}
                onMouseEnter={() => onHoverChange(row.code)}
                onClick={() => {
                  if (!isOpen) pendingFocusCodeRef.current = row.code;
                  onToggle(row.code);
                }}
              >
                <td className="etf-num etf-rank">
                  {inRadarBubble && (
                    <i
                      className="etf-acc-bubble-dot"
                      data-tone={rowRadarTone(row, direction)}
                      aria-hidden="true"
                    />
                  )}
                  {index + 1}
                </td>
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
                  <span className="etf-acc-mini-bar" aria-hidden="true">
                    <i style={{ width: `${countBarPct}%` }} />
                  </span>
                  <span className="etf-acc-count">{count}개</span>
                  {direction === "buy" && row.addedEtfCount > 0 && (
                    <span className="etf-acc-added">신규 {row.addedEtfCount}</span>
                  )}
                  {direction === "sell" && row.removedEtfCount > 0 && (
                    <span className="etf-acc-removed">편출 {row.removedEtfCount}</span>
                  )}
                </td>
                <td className="etf-num" data-direction={changeDirection}>
                  {mag !== null && (
                    <span className="etf-acc-mini-bar" aria-hidden="true">
                      <i data-direction={direction === "buy" ? "up" : "down"} style={{ width: `${changeBarPct}%` }} />
                    </span>
                  )}
                  {row.medianRealChange === null ? copy.radarNullTick : formatMedianRealChange(row.medianRealChange)}
                </td>
                <td className="etf-ma-cell etf-hide-s">
                  <MaMarks ma={row.ma} />
                </td>
                <td className="etf-num etf-acc-col-act">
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
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const { direction, window: windowOption, scope: style, filters, selected: expanded, order, limit, scale, zoom } = state;
  const [brush, setBrush] = useState<RadarBrushDomain | null>(null);
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const [tableQuery, setTableQuery] = useState("");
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
  const trimmedTableQuery = tableQuery.trim().toLowerCase();
  const visibleTableRows = useMemo(() => {
    if (trimmedTableQuery === "") return zoomedRows;
    return zoomedRows.filter(
      (row) => row.name.toLowerCase().includes(trimmedTableQuery) || row.code.toLowerCase().includes(trimmedTableQuery),
    );
  }, [zoomedRows, trimmedTableQuery]);

  const bubbleCap = limit === "50" ? 50 : 20;
  const bubbleCodes = useMemo(
    () => new Set(zoomedRows.slice(0, bubbleCap).map((row) => row.code)),
    [zoomedRows, bubbleCap],
  );
  const { maxCount, maxMagLog } = useMemo(() => {
    const allRows = data?.rows ?? [];
    let hiCount = 4;
    let hiMag = 0.5;
    for (const row of allRows) {
      const c = rowEtfCount(row, direction);
      if (c > hiCount) hiCount = c;
      const m = rowMagnitude(row, direction);
      if (m !== null && m > hiMag) hiMag = m;
    }
    return { maxCount: hiCount, maxMagLog: Math.log1p(9 * hiMag) };
  }, [data, direction]);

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

  if (!desktop) {
    const phoneHeading = direction === "buy" ? "여러 ETF가 함께 늘린 종목" : "여러 ETF가 함께 줄인 종목";
    const phoneVerb = direction === "buy" ? "늘림" : "줄임";
    return (
      <>
        <div className="phone-etf-chip-scroll" role="group" aria-label="함께 산 종목 조건">
          {DIRECTION_CHOICES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="phone-etf-chip-btn"
              aria-pressed={direction === opt.value}
              onClick={() => {
                if (opt.value === direction) return;
                setBrush(null);
                setHoveredCode(null);
                onChange({ ...state, direction: opt.value, filters: [], selected: null, zoom: "all" });
              }}
            >
              {opt.label}
            </button>
          ))}
          {WINDOW_CHOICES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="phone-etf-chip-btn"
              aria-pressed={windowOption === opt.value}
              onClick={() => {
                if (opt.value === windowOption) return;
                setBrush(null);
                setHoveredCode(null);
                onChange({ ...state, window: opt.value, selected: null });
              }}
            >
              {opt.label}
            </button>
          ))}
          {STYLE_CHOICES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="phone-etf-chip-btn"
              aria-pressed={style === opt.value}
              onClick={() => {
                if (opt.value === style) return;
                setBrush(null);
                setHoveredCode(null);
                onChange({ ...state, scope: opt.value, selected: null });
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {data !== null && data.rows.length > 0 && (
          <div className="phone-etf-chip-scroll" role="group" aria-label="동시 매집 필터">
            {copy.chips.map((option) => (
              <button
                key={option.value}
                type="button"
                className="phone-etf-chip-btn"
                aria-pressed={conditions.has(option.value)}
                onClick={() => toggleCondition(option.value, !conditions.has(option.value))}
              >
                {option.label}
              </button>
            ))}
            {hasNonDefault && (
              <button
                type="button"
                className="phone-etf-chip-btn"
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
        )}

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
          <section className="phone-etf-card" aria-label={phoneHeading}>
            <div className="phone-etf-sec-row">
              <h3 className="phone-etf-sec-title">{phoneHeading}</h3>
              <span className="phone-etf-sec-meta">{windowOption}일</span>
            </div>
            <input
              type="search"
              className="phone-etf-search-input"
              aria-label="종목 검색"
              placeholder="종목명·코드 검색"
              value={tableQuery}
              onChange={(event) => setTableQuery(event.target.value)}
            />
            {visibleTableRows.length === 0 ? (
              <Notice title="선택한 조건에 맞는 종목이 없습니다" wide={false} />
            ) : (
              <ul className="phone-etf-list" aria-label={phoneHeading}>
                {visibleTableRows.map((row) => {
                  const count = rowEtfCount(row, direction);
                  const edge = rowEdgeCount(row, direction);
                  const changeDirection =
                    row.medianRealChange === null
                      ? "flat"
                      : row.medianRealChange > 0
                        ? "up"
                        : row.medianRealChange < 0
                          ? "down"
                          : "flat";
                  return (
                    <li key={row.code}>
                      <button
                        type="button"
                        className="phone-etf-row-btn"
                        data-code={row.code}
                        aria-label={`${row.name} 담은 ETF 보기`}
                        onClick={() => onOpenReverse(row.code)}
                      >
                        <span className="phone-etf-row-main">
                          <span className="phone-etf-row-title">{row.name}</span>
                          <span className="phone-etf-row-sub">
                            <span>ETF {count}곳이 {phoneVerb}</span>
                            {edge > 0 && (
                              <span>
                                · {copy.edgeLabel} {edge}
                              </span>
                            )}
                            <span className="etf-ma-cell">
                              <MaMarks ma={row.ma} />
                            </span>
                          </span>
                        </span>
                        <span className="phone-etf-row-side">
                          <span className="phone-etf-row-val" data-direction={changeDirection}>
                            {row.medianRealChange === null
                              ? copy.radarNullTick
                              : formatMedianRealChange(row.medianRealChange)}
                          </span>
                          <span className="phone-etf-row-note">{row.code}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
      </>
    );
  }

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
          <TopConvictionStrip
            rows={filteredRows}
            direction={direction}
            expanded={activeExpanded}
            hovered={hoveredCode}
            onToggle={(code) => onChange({ ...state, selected: activeExpanded === code ? null : code })}
            onHoverChange={setHoveredCode}
          />
          <div
            className="etf-acc-split etf-card-wide"
            data-empty={filteredRows.length === 0 ? "true" : undefined}
            data-has-detail={selectedRow !== null ? "true" : undefined}
          >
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
            <section className="etf-card etf-acc-table" aria-label={copy.tableSectionLabel}>
              <div className="etf-card-head">
                <h3>
                  {copy.tableHeading} ·{" "}
                  {visibleTableRows.length === filteredRows.length
                    ? `${filteredRows.length}종목`
                    : `${visibleTableRows.length} / ${filteredRows.length}종목`}
                </h3>
                {filteredRows.length > 0 && (
                  <div className="etf-acc-head-right">
                    <input
                      type="search"
                      className="etf-inline-search etf-acc-search"
                      aria-label="순위표 검색"
                      placeholder="종목명·코드 검색"
                      value={tableQuery}
                      onChange={(event) => setTableQuery(event.target.value)}
                    />
                    <MaLegend />
                  </div>
                )}
              </div>
              {filteredRows.length === 0 ? (
                <Notice title="선택한 조건에 맞는 종목이 없습니다" wide={false}>
                  다른 필터를 선택해 보세요
                </Notice>
              ) : visibleTableRows.length === 0 ? (
                <Notice title="조건에 맞는 종목이 없습니다" wide={false}>
                  <div className="etf-entity-actions">
                    {trimmedTableQuery !== "" && (
                      <button type="button" className="btn btn-sm" onClick={() => setTableQuery("")}>
                        검색 지우기
                      </button>
                    )}
                    {isZoomed && (
                      <button type="button" className="btn btn-sm" onClick={resetZoom}>
                        구간 리셋
                      </button>
                    )}
                  </div>
                </Notice>
              ) : (
                <AccumulationRows
                  rows={visibleTableRows}
                  direction={direction}
                  expanded={activeExpanded}
                  hovered={hoveredCode}
                  bubbleCodes={bubbleCodes}
                  maxCount={maxCount}
                  maxMagLog={maxMagLog}
                  contribId={contribId}
                  sort={order}
                  onSort={(key) => onChange({ ...state, order: nextSort(order, key) })}
                  onSelect={(code) => {
                    if (activeExpanded !== code) onChange({ ...state, selected: code });
                  }}
                  onToggle={(code) => onChange({ ...state, selected: activeExpanded === code ? null : code })}
                  onHoverChange={setHoveredCode}
                  onSendStock={(row) => send({ code: row.code, name: row.name })}
                  onOpenReverse={onOpenReverse}
                />
              )}
            </section>
            {filteredRows.length > 0 && (
              <ContributorsSection
                id={contribId}
                row={selectedRow}
                direction={direction}
                onClose={() => onChange({ ...state, selected: null })}
                onOpenFund={onOpenFund}
                onSendStock={(row) => send({ code: row.code, name: row.name })}
                onOpenReverse={onOpenReverse}
              />
            )}
          </div>
        </>
      )}
    </>
  );
}
