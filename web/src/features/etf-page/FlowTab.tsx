import { useMemo, useState } from "react";
import { type EtfFlowWindow, useEtfFlows } from "../../api/etf";
import type { EtfFlowDirection } from "../../api/generated/EtfFlowDirection";
import type { EtfFlowRankRow } from "../../api/generated/EtfFlowRankRow";
import type { EtfFlowScope } from "../../api/generated/EtfFlowScope";
import { Badge } from "../ui/Badge";
import type { SegmentedOption } from "../ui/Segmented";
import { Failure, Loading, Notice } from "./EtfStates";
import { SharesNotConfiguredCard, SharesStatusBanner } from "./SharesStatusCard";
import {
  flowDirectionOf,
  formatFlowWon,
  formatSignedPercent,
} from "./etfModel";
import {
  DEFAULT_FLOW_STATE,
  type FlowFilterKey,
  type FlowUrlState,
  type FlowWindowOption,
  flowServerSortOf,
} from "./etfUrlState";
import { type SortAccessors, sortRows } from "./tableSort";

const VISIBLE_ROWS = 40;

const WINDOW_CHOICES: readonly SegmentedOption<FlowWindowOption>[] = [
  { value: "1", label: "1일" },
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
  { value: "60", label: "60일" },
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

interface FlowTabProps {
  state: FlowUrlState;
  onChange: (next: FlowUrlState) => void;
  onOpenShares: (code: string) => void;
  onOpenAccumulation: () => void;
}

export function FlowTab({ state, onChange, onOpenShares, onOpenAccumulation }: FlowTabProps) {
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

  if (flows.isPending) return <Loading label="ETF 자금 흐름을 불러오는 중입니다" />;
  if (flows.isLoadingError) return <Failure what="자금 흐름" retry={() => void flows.refetch()} />;

  const { status, summary } = flows.data;
  if (status.state === "not_configured") {
    return <SharesNotConfiguredCard onOpenAccumulation={onOpenAccumulation} />;
  }

  const grossWon = summary.inflowTotalWon + Math.abs(summary.outflowTotalWon);
  const inflowPct = grossWon > 0 ? Math.round((summary.inflowTotalWon / grossWon) * 100) : 50;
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
          현재 쌓인 날 {status.collectedDays}일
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
