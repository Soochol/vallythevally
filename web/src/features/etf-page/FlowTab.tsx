import { useMemo, useState } from "react";
import { type EtfFlowWindow, useEtfFlows } from "../../api/etf";
import type { EtfFlowDirection } from "../../api/generated/EtfFlowDirection";
import type { EtfFlowRankRow } from "../../api/generated/EtfFlowRankRow";
import type { EtfFlowScope } from "../../api/generated/EtfFlowScope";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { Select } from "../menu/Select";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { ControlBar } from "./ControlBar";
import { Failure, Loading, Notice } from "./EtfStates";
import { HelpTip } from "./HelpTip";
import { type KpiCell, KpiStrip } from "./KpiStrip";
import { SharesNotConfiguredCard, SharesStatusBanner } from "./SharesStatusCard";
import { SortHeader } from "./SortHeader";
import {
  flowDirectionOf,
  formatAumWon,
  formatFlowWon,
  formatPremiumBps,
  formatSharesCount,
  formatSignedPercent,
} from "./etfModel";
import {
  DEFAULT_FLOW_STATE,
  type FlowFilterKey,
  type FlowUrlState,
  type FlowWindowOption,
  flowServerSortOf,
} from "./etfUrlState";
import { type SortAccessors, nextSort, sortRows } from "./tableSort";
import { TableHead } from "../ui/ColHead";

const VISIBLE_ROWS = 40;

const WINDOW_CHOICES: readonly SegmentedOption<FlowWindowOption>[] = [
  { value: "1", label: "1일" },
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
  { value: "60", label: "60일" },
];

const DIRECTION_CHOICES: readonly SegmentedOption<EtfFlowDirection>[] = [
  { value: "all", label: "유입·유출 대비" },
  { value: "inflow", label: "순유입 TOP" },
  { value: "outflow", label: "순유출 TOP" },
];

const SCOPE_CHOICES: readonly { value: EtfFlowScope; label: string }[] = [
  { value: "all", label: "KRX 전종목" },
  { value: "catalog", label: "분석 대상 ETF" },
  { value: "active", label: "액티브만" },
  { value: "passive", label: "패시브만" },
];

const FLOW_ACCESSORS: SortAccessors<EtfFlowRankRow> = {
  name: (row) => row.name,
  amount: (row) => row.netFlowWon,
  share_pct: (row) => row.shareChangePct,
  flow_ratio: (row) => row.flowToAumPct,
  aum: (row) => row.aumWon,
  streak: (row) => row.streakDays,
  premium: (row) => row.premiumBps,
};

const toWindow = (value: FlowWindowOption): EtfFlowWindow =>
  value === "1" ? 1 : value === "20" ? 20 : value === "60" ? 60 : 5;

function FlowSparkBars({ values }: { values: readonly number[] }) {
  const width = 76;
  const height = 22;
  const mid = height / 2;
  const maxAbs = Math.max(1, ...values.map((v) => Math.abs(v)));
  const barWidth = 5;
  const gap = 2.5;
  return (
    <svg className="etf-flow-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <line x1={0} y1={mid} x2={width} y2={mid} className="etf-flow-spark-zero" />
      {values.map((value, idx) => {
        const x = idx * (barWidth + gap) + 1;
        const barHeight = Math.max(1.5, (Math.abs(value) / maxAbs) * (mid - 2));
        const y = value >= 0 ? mid - barHeight : mid;
        const tone = value > 0 ? "up" : value < 0 ? "down" : "flat";
        return (
          <rect
            key={idx}
            x={x}
            y={y}
            width={barWidth}
            height={barHeight}
            rx={1}
            className="etf-flow-spark-bar"
            data-tone={tone}
          />
        );
      })}
    </svg>
  );
}

function RankBarsColumn({
  title,
  totalWon,
  tone,
  rows,
  onOpenShares,
}: {
  title: string;
  totalWon: number;
  tone: "up" | "down";
  rows: readonly EtfFlowRankRow[];
  onOpenShares: (code: string) => void;
}) {
  const maxAbs = Math.max(1, ...rows.map((row) => Math.abs(row.netFlowWon)));
  return (
    <div className="etf-flow-rank-box">
      <div className="etf-flow-rank-head" data-direction={tone}>
        <span>{title}</span>
        <span>{formatFlowWon(totalWon, true)}</span>
      </div>
      {rows.length === 0 ? (
        <p className="etf-alpha-empty">해당 방향의 유출입 ETF가 없습니다</p>
      ) : (
        <div className="etf-flow-bars">
          {rows.map((row, idx) => {
            const pct = Math.max(6, Math.round((Math.abs(row.netFlowWon) / maxAbs) * 100));
            return (
              <button
                key={row.code}
                type="button"
                className="etf-flow-bar-row"
                data-code={row.code}
                onClick={() => onOpenShares(row.code)}
              >
                <span className="etf-flow-bar-rank">{idx + 1}</span>
                <span className="etf-flow-bar-info">
                  <span className="etf-flow-bar-name">{row.name}</span>
                  <span className="etf-flow-bar-meta">
                    <span>{row.code}</span>
                    <span>좌수 {formatSignedPercent(row.shareChangePct)}</span>
                  </span>
                </span>
                <span className="etf-flow-bar-track" aria-hidden="true">
                  <i data-direction={tone} style={{ width: `${pct}%` }} />
                </span>
                <span className="etf-flow-bar-val" data-direction={tone}>
                  {formatFlowWon(row.netFlowWon, true)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface FlowTabProps {
  state: FlowUrlState;
  onChange: (next: FlowUrlState) => void;
  onOpenShares: (code: string) => void;
  onOpenAccumulation: () => void;
}

export function FlowTab({ state, onChange, onOpenShares, onOpenAccumulation }: FlowTabProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const { window: windowOption, direction, scope, filters, order } = state;
  const [showAll, setShowAll] = useState(false);
  const streakOnly = filters.includes("streak");
  const largeAumOnly = filters.includes("large");
  const effectiveOrder = order ?? { key: "amount", descending: true };
  const serverSort = flowServerSortOf(effectiveOrder);
  const hasNonDefault =
    windowOption !== "5" ||
    direction !== "all" ||
    scope !== "all" ||
    filters.length > 0 ||
    order !== null;

  const toggleFilter = (key: FlowFilterKey, next: boolean) => {
    const updated = next ? [...filters, key] : filters.filter((item) => item !== key);
    onChange({ ...state, filters: updated });
  };

  const windowDays = toWindow(windowOption);
  const flows = useEtfFlows(windowDays, direction, scope, serverSort, 100);

  const filteredRows = useMemo(() => {
    const base = flows.data?.rows ?? [];
    return base.filter((row) => {
      if (streakOnly && Math.abs(row.streakDays) < 3) return false;
      if (largeAumOnly && row.aumWon < 100_000_000_000) return false;
      return true;
    });
  }, [flows.data, streakOnly, largeAumOnly]);

  const sortedRows = useMemo(
    () => sortRows(filteredRows, effectiveOrder, FLOW_ACCESSORS),
    [filteredRows, effectiveOrder],
  );
  const shownRows = showAll ? sortedRows : sortedRows.slice(0, VISIBLE_ROWS);

  const topInflows = useMemo(
    () =>
      filteredRows
        .filter((row) => row.netFlowWon > 0)
        .toSorted((a, b) => b.netFlowWon - a.netFlowWon)
        .slice(0, 6),
    [filteredRows],
  );

  const topOutflows = useMemo(
    () =>
      filteredRows
        .filter((row) => row.netFlowWon < 0)
        .toSorted((a, b) => a.netFlowWon - b.netFlowWon)
        .slice(0, 6),
    [filteredRows],
  );

  if (flows.isPending) return <Loading label="ETF 자금 흐름을 불러오는 중입니다" />;
  if (flows.isError) return <Failure what="자금 흐름" retry={() => void flows.refetch()} />;

  const { status, summary, fromDate, toDate } = flows.data;
  if (status.state === "not_configured") {
    return <SharesNotConfiguredCard onOpenAccumulation={onOpenAccumulation} />;
  }

  const grossWon = summary.inflowTotalWon + Math.abs(summary.outflowTotalWon);
  const inflowPct = grossWon > 0 ? Math.round((summary.inflowTotalWon / grossWon) * 100) : 50;
  const periodLabel =
    fromDate !== null && toDate !== null
      ? `${fromDate} ~ ${toDate} · KRX ${status.collectedDays}영업일 수집`
      : `KRX ${status.collectedDays}영업일 수집`;

  const kpiCells: readonly KpiCell[] = [
    {
      label: `${windowDays}일 순자금 합계`,
      value: formatFlowWon(summary.totalNetFlowWon, true),
      valueClassName: "etf-flow-kpi",
      valueDirection: flowDirectionOf(summary.totalNetFlowWon),
      sub: (
        <>
          <span>
            유입 {formatFlowWon(summary.inflowTotalWon, false)} · 유출{" "}
            {formatFlowWon(Math.abs(summary.outflowTotalWon), false)}
          </span>
          <span className="etf-pair-bar" aria-hidden="true">
            <i className="etf-pair-bar-buy" style={{ width: `${inflowPct}%` }} />
            <i className="etf-pair-bar-sell" style={{ width: `${100 - inflowPct}%` }} />
          </span>
        </>
      ),
    },
    {
      label: "설정 · 환매 확산도",
      value: (
        <>
          <span className="etf-flow-up">{summary.inflowEtfCount}</span> /{" "}
          <span className="etf-flow-down">{summary.outflowEtfCount}</span>
        </>
      ),
      sub: `전체 ${summary.totalEtfCount}개 중 유입 비중 ${inflowPct}%`,
    },
    {
      label: "최대 자금 유입",
      value:
        summary.topInflowCode !== null && summary.topInflowName !== null ? (
          <button
            type="button"
            className="etf-flow-kpi-link"
            onClick={() => onOpenShares(summary.topInflowCode!)}
          >
            {summary.topInflowName}
          </button>
        ) : (
          "-"
        ),
      sub:
        summary.topInflowWon !== null ? (
          <span className="etf-flow-up">{formatFlowWon(summary.topInflowWon, true)}</span>
        ) : undefined,
    },
    {
      label: "최대 자금 유출",
      value:
        summary.topOutflowCode !== null && summary.topOutflowName !== null ? (
          <button
            type="button"
            className="etf-flow-kpi-link"
            onClick={() => onOpenShares(summary.topOutflowCode!)}
          >
            {summary.topOutflowName}
          </button>
        ) : (
          "-"
        ),
      sub:
        summary.topOutflowWon !== null ? (
          <span className="etf-flow-down">{formatFlowWon(summary.topOutflowWon, true)}</span>
        ) : undefined,
    },
  ];

  const handleSort = (key: string) => {
    onChange({ ...state, order: nextSort(effectiveOrder, key) });
  };

  if (!desktop) {
    const phoneDirectionChoices: readonly { value: EtfFlowDirection; label: string }[] = [
      { value: "all", label: "전체" },
      { value: "inflow", label: "유입" },
      { value: "outflow", label: "유출" },
    ];
    const maxAbsFlow = Math.max(1, ...shownRows.map((row) => Math.abs(row.netFlowWon)));

    return (
      <>
        <SharesStatusBanner status={status} />

        <div className="phone-etf-chip-scroll" role="group" aria-label="자금 집계 기간">
          {WINDOW_CHOICES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="phone-etf-chip-btn"
              aria-pressed={windowOption === opt.value}
              onClick={() => onChange({ ...state, window: opt.value })}
            >
              {opt.label}
            </button>
          ))}
          {phoneDirectionChoices.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="phone-etf-chip-btn"
              aria-pressed={direction === opt.value}
              onClick={() => onChange({ ...state, direction: opt.value })}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="phone-etf-chip-scroll" role="group" aria-label="자금 흐름 대상 및 조건">
          {SCOPE_CHOICES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="phone-etf-chip-btn"
              aria-pressed={scope === opt.value}
              onClick={() => onChange({ ...state, scope: opt.value })}
            >
              {opt.label}
            </button>
          ))}
          <button
            type="button"
            className="phone-etf-chip-btn"
            aria-pressed={streakOnly}
            onClick={() => toggleFilter("streak", !streakOnly)}
          >
            3일+ 연속
          </button>
          <button
            type="button"
            className="phone-etf-chip-btn"
            aria-pressed={largeAumOnly}
            onClick={() => toggleFilter("large", !largeAumOnly)}
          >
            AUM 1,000억+
          </button>
          {hasNonDefault && (
            <button
              type="button"
              className="phone-etf-chip-btn"
              onClick={() => onChange(DEFAULT_FLOW_STATE)}
            >
              초기화
            </button>
          )}
        </div>

        {status.collectedDays < 2 ? (
          <Notice title="상장좌수 자료가 2영업일 이상 쌓이면 자금 흐름이 집계됩니다">
            현재 수집일 {status.collectedDays}일
          </Notice>
        ) : (
          <>
            <section className="phone-etf-kpi-grid" aria-label="자금 흐름 요약">
              <div className="phone-etf-kpi">
                <span className="phone-etf-kpi-label">{windowDays}일 순자금</span>
                <span
                  className="phone-etf-kpi-val"
                  data-direction={flowDirectionOf(summary.totalNetFlowWon)}
                >
                  {formatFlowWon(summary.totalNetFlowWon, true)}
                </span>
                <span className="phone-etf-kpi-sub">
                  유입 {formatFlowWon(summary.inflowTotalWon, false)} · 유출{" "}
                  {formatFlowWon(Math.abs(summary.outflowTotalWon), false)}
                </span>
              </div>
              <div className="phone-etf-kpi">
                <span className="phone-etf-kpi-label">돈이 들어온 ETF</span>
                <span className="phone-etf-kpi-val">
                  {summary.inflowEtfCount} / {summary.totalEtfCount}개
                </span>
                <span className="phone-etf-kpi-sub">
                  유출 {summary.outflowEtfCount}개 · 유입 비중 {inflowPct}%
                </span>
              </div>
            </section>

            <section className="phone-etf-card" aria-label="자금 유출입 순위">
              <div className="phone-etf-sec-row">
                <h3 className="phone-etf-sec-title">돈이 들어온 순서 ({sortedRows.length}개)</h3>
                <span className="phone-etf-sec-meta">{windowDays}일</span>
              </div>
              {shownRows.length === 0 ? (
                <Notice title="선택한 조건에 맞는 ETF가 없습니다" wide={false} />
              ) : (
                <ul className="phone-etf-list" aria-label="자금 유출입 순위 목록">
                  {shownRows.map((row) => {
                    const dir = flowDirectionOf(row.netFlowWon);
                    const pct = Math.max(4, Math.round((Math.abs(row.netFlowWon) / maxAbsFlow) * 50));
                    return (
                      <li key={row.code}>
                        <button
                          type="button"
                          className="phone-etf-diverge-row"
                          data-code={row.code}
                          onClick={() => onOpenShares(row.code)}
                        >
                          <span className="phone-etf-row-main">
                            <span className="phone-etf-row-title">{row.name}</span>
                            <span className="phone-etf-row-sub">
                              <span>{row.code}</span>
                              <span>좌수 {formatSignedPercent(row.shareChangePct)}</span>
                              {row.streakDays >= 2 && <Badge tone="up">▲ {row.streakDays}일</Badge>}
                              {row.streakDays <= -2 && (
                                <Badge tone="down">▼ {Math.abs(row.streakDays)}일</Badge>
                              )}
                            </span>
                          </span>
                          <span className="phone-etf-diverge-track" aria-hidden="true">
                            <span className="phone-etf-diverge-mid" />
                            {dir !== "flat" && (
                              <span
                                className="phone-etf-diverge-fill"
                                data-direction={dir}
                                style={{ width: `${pct}%` }}
                              />
                            )}
                          </span>
                          <span className="phone-etf-diverge-val" data-direction={dir}>
                            {formatFlowWon(row.netFlowWon, true)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {sortedRows.length > VISIBLE_ROWS && (
                <button
                  type="button"
                  className="phone-etf-btn"
                  aria-expanded={showAll}
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sortedRows.length}개)`}
                </button>
              )}
            </section>
          </>
        )}
      </>
    );
  }

  return (
    <>
      <SharesStatusBanner status={status} />

      <ControlBar
        label="자금 흐름 필터"
        meta={periodLabel}
        below={
          <div className="etf-chip-row" role="group" aria-label="자금 흐름 조건 필터">
            <Chip pressed={streakOnly} onPressedChange={(next) => toggleFilter("streak", next)}>
              3일+ 연속
            </Chip>
            <Chip pressed={largeAumOnly} onPressedChange={(next) => toggleFilter("large", next)}>
              AUM 1,000억+
            </Chip>
            {hasNonDefault && (
              <button type="button" className="btn btn-sm" onClick={() => onChange(DEFAULT_FLOW_STATE)}>
                초기화
              </button>
            )}
          </div>
        }
      >
        <Segmented
          label="자금 집계 기간"
          mode="pressed"
          size="sm"
          className="etf-seg-inline"
          options={WINDOW_CHOICES}
          value={windowOption}
          onChange={(next) => onChange({ ...state, window: next })}
        />
        <span className="etf-controls-sep" aria-hidden="true" />
        <Segmented
          label="유출입 방향"
          mode="pressed"
          size="sm"
          className="etf-seg-inline"
          options={DIRECTION_CHOICES}
          value={direction}
          onChange={(next) => onChange({ ...state, direction: next })}
        />
        <span className="etf-controls-sep" aria-hidden="true" />
        <Select
          label="대상"
          className="etf-select"
          value={scope}
          options={SCOPE_CHOICES}
          onChange={(next) => onChange({ ...state, scope: next })}
        />
      </ControlBar>

      {status.collectedDays < 2 ? (
        <Notice title="상장좌수 자료가 2영업일 이상 쌓이면 자금 흐름이 집계됩니다">
          현재 수집일 {status.collectedDays}일
        </Notice>
      ) : (
        <>
          <KpiStrip label="자금 흐름 요약" cells={kpiCells} />

          <section className="etf-card etf-card-wide" aria-label="설정·환매 상위 비교">
            <div className="etf-card-head">
              <h3 className="page-section-title">
                {windowDays}일 설정·환매 TOP
                <HelpTip
                  label="추정 순자금 유출입 설명"
                  text="일별 상장좌수 증감(ΔLIST_SHRS) × 당일 NAV를 기간 합산한 추정 순자금 흐름입니다. 액면분할·병합일은 0으로 보정합니다."
                />
              </h3>
            </div>
            <div className="etf-flow-split-grid">
              {direction !== "outflow" && (
                <RankBarsColumn
                  title="▲ 자금 순유입 TOP 6"
                  totalWon={summary.inflowTotalWon}
                  tone="up"
                  rows={topInflows}
                  onOpenShares={onOpenShares}
                />
              )}
              {direction !== "inflow" && (
                <RankBarsColumn
                  title="▼ 자금 순유출 TOP 6"
                  totalWon={summary.outflowTotalWon}
                  tone="down"
                  rows={topOutflows}
                  onOpenShares={onOpenShares}
                />
              )}
            </div>
          </section>

          <section className="etf-card etf-card-wide" aria-label="자금 유출입 순위">
            <div className="etf-card-head">
              <h3 className="page-section-title">자금 유출입 상세 순위 ({sortedRows.length}개)</h3>
              <span className="etf-table-hint">행 클릭: 그 ETF의 좌수·자금</span>
            </div>
            <div className="etf-table-wrap">
              <table className="etf-table" aria-label="자금 유출입 랭킹 표">
                <TableHead data-surface="page">
                  <tr>
                    <th scope="col">#</th>
                    <SortHeader columnKey="name" label="ETF" sort={effectiveOrder} onSort={handleSort} />
                    <SortHeader
                      columnKey="amount"
                      label={`${windowDays}일 추정 순유입`}
                      sort={effectiveOrder}
                      onSort={handleSort}
                      numeric
                    />
                    <SortHeader
                      columnKey="share_pct"
                      label="좌수 증감"
                      sort={effectiveOrder}
                      onSort={handleSort}
                      numeric
                      hide="m"
                    />
                    <SortHeader
                      columnKey="flow_ratio"
                      label="AUM 대비"
                      sort={effectiveOrder}
                      onSort={handleSort}
                      numeric
                      hide="s"
                    />
                    <SortHeader
                      columnKey="aum"
                      label="순자산총액"
                      sort={effectiveOrder}
                      onSort={handleSort}
                      numeric
                      hide="s"
                    />
                    <SortHeader
                      columnKey="streak"
                      label="연속 흐름"
                      sort={effectiveOrder}
                      onSort={handleSort}
                      numeric
                      hide="m"
                    />
                    <th scope="col" className="etf-hide-m">최근 10일</th>
                    <SortHeader
                      columnKey="premium"
                      label="괴리율"
                      sort={effectiveOrder}
                      onSort={handleSort}
                      numeric
                      hide="m"
                    />
                    <th scope="col" className="etf-num" aria-hidden="true" />
                  </tr>
                </TableHead>
                <tbody>
                  {shownRows.length === 0 ? (
                    <tr className="etf-empty-row">
                      <td colSpan={10}>선택한 조건에 맞는 ETF가 없습니다</td>
                    </tr>
                  ) : (
                    shownRows.map((row, idx) => {
                      const flowDir = flowDirectionOf(row.netFlowWon);
                      return (
                        <tr
                          key={row.code}
                          data-code={row.code}
                          onClick={() => onOpenShares(row.code)}
                        >
                          <td className="etf-rank">{idx + 1}</td>
                          <td>
                            <span className="etf-stock-cell">
                              <span className="etf-row-name">{row.name}</span>
                              <span className="etf-row-code">{row.code}</span>
                              {row.style !== null ? (
                                <Badge tone={row.style === "active" ? "accent" : "neutral"}>
                                  {row.style === "active" ? "액티브" : "패시브"}
                                </Badge>
                              ) : (
                                <Badge tone="neutral">KRX</Badge>
                              )}
                            </span>
                          </td>
                          <td className="etf-num" data-direction={flowDir}>
                            {formatFlowWon(row.netFlowWon, true)}
                          </td>
                          <td className="etf-num etf-hide-m" data-direction={flowDirectionOf(row.shareChange)}>
                            {formatSharesCount(row.shareChange, true)}{" "}
                            <span className="etf-muted">({formatSignedPercent(row.shareChangePct)})</span>
                          </td>
                          <td className="etf-num etf-hide-s" data-direction={flowDir}>
                            {formatSignedPercent(row.flowToAumPct)}
                          </td>
                          <td className="etf-num etf-hide-s">{formatAumWon(row.aumWon)}</td>
                          <td className="etf-num etf-hide-m">
                            {row.streakDays >= 2 ? (
                              <Badge tone="up">▲ {row.streakDays}일</Badge>
                            ) : row.streakDays <= -2 ? (
                              <Badge tone="down">▼ {Math.abs(row.streakDays)}일</Badge>
                            ) : (
                              <span className="etf-muted">-</span>
                            )}
                          </td>
                          <td className="etf-hide-m">
                            <FlowSparkBars values={row.sparklineFlow} />
                          </td>
                          <td className="etf-num etf-muted etf-hide-m">{formatPremiumBps(row.premiumBps)}</td>
                          <td className="etf-num etf-row-chevron" aria-hidden="true">
                            ›
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
              {sortedRows.length > VISIBLE_ROWS && (
                <button
                  type="button"
                  className="btn etf-show-all"
                  aria-expanded={showAll}
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sortedRows.length}개)`}
                </button>
              )}
            </div>
          </section>
        </>
      )}
    </>
  );
}
