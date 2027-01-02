import { useMemo, useState } from "react";
import { useEtfChanges, useEtfHistory } from "../../api/etf";
import type { EtfChangeKind } from "../../api/generated/EtfChangeKind";
import type { EtfChangePair } from "../../api/generated/EtfChangePair";
import { PhoneTable } from "../phone-ui";
import { Badge } from "../ui/Badge";
import { Notice as UiNotice } from "../ui/Notice";
import type { SegmentedOption } from "../ui/Segmented";
import { Failure, Loading, Notice } from "./EtfStates";
import {
  type DisplayedChangeRow,
  type HistoryKindFilter,
  filterChangeRows,
  formatScale,
  fullRangePair,
  pairOf,
  projectChangeRow,
} from "./etfModel";
import type { HistoryUrlState, HistoryXrayOption } from "./etfUrlState";
import { EtfName, QuantityChange, sortStateOf, tableSortOf } from "./PhoneEtfCells";
import { type SortAccessors, type SortState, sortRows } from "./tableSort";

const VISIBLE_ROWS = 40;

const KIND_RANK: Record<EtfChangeKind, number> = {
  added: 4,
  increased: 3,
  decreased: 2,
  removed: 1,
  unchanged: 0,
};

type SegmentedKind = "all" | "changed" | "added" | "increased" | "decreased" | "removed";

const KIND_OPTIONS: readonly SegmentedOption<SegmentedKind>[] = [
  { value: "all", label: "전체" },
  { value: "changed", label: "변동만" },
  { value: "added", label: "편입" },
  { value: "increased", label: "늘림" },
  { value: "decreased", label: "줄임" },
  { value: "removed", label: "편출" },
];

type ChangeColumnKey = "name" | "before" | "after" | "change";

const formatQuantity = (quantity: number | null) => (quantity === null ? "—" : quantity.toLocaleString("ko-KR"));

const CHANGE_ACCESSORS: SortAccessors<DisplayedChangeRow> = {
  name: (item) => item.row.name,
  before: (item) => item.row.beforeQuantity,
  after: (item) => item.row.afterQuantity,
  change: (item) => item.change,
  kind: (item) => KIND_RANK[item.kind],
};

interface HistoryTabProps {
  code: string;
  state: HistoryUrlState;
  onChange: (next: HistoryUrlState) => void;
  onOpenReverse: (stockCode: string) => void;
}

function Timeline({
  pairs,
  selected,
  fullRange,
  rangePair,
  onPair,
  onToggleFullRange,
}: {
  pairs: readonly EtfChangePair[];
  selected: EtfChangePair;
  fullRange: boolean;
  rangePair: { before: string; after: string } | null;
  onPair: (after: string) => void;
  onToggleFullRange: (next: boolean) => void;
}) {
  return (
    <section className="phone-etf-section" aria-label="날짜 쌍 타임라인">
      <div className="phone-etf-sec-row">
        <h3 className="phone-etf-sec-title">자료 날짜 · 최근순</h3>
        {rangePair !== null && (
          <button
            type="button"
            className="phone-etf-chip-btn"
            aria-pressed={fullRange}
            onClick={() => onToggleFullRange(!fullRange)}
          >
            전체 구간
          </button>
        )}
      </div>
      <div className="phone-etf-chip-scroll" role="group" aria-label="날짜 선택">
        {pairs.map((pair) => {
          const buys = pair.added + pair.increased;
          const sells = pair.removed + pair.decreased;
          const isSelected = !fullRange && pair === selected;
          return (
            <button
              key={pair.after}
              type="button"
              className="phone-etf-timeline-chip"
              data-pair={pair.after}
              aria-pressed={isSelected}
              aria-label={`${pair.before}부터 ${pair.after}까지`}
              onClick={() => onPair(pair.after)}
            >
              <span>{pair.after.slice(5)}</span>
              <span className="etf-pair-counts">
                {buys > 0 && <span data-kind="increased">+{buys}</span>}
                {sells > 0 && <span data-kind="decreased">−{sells}</span>}
                {buys === 0 && sells === 0 && <span className="etf-muted">-</span>}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Changes({
  code,
  pair,
  xray,
  kindFilter,
  sort,
  onXray,
  onKindFilter,
  onSort,
  onOpenReverse,
}: {
  code: string;
  pair: { before: string; after: string };
  xray: HistoryXrayOption;
  kindFilter: HistoryKindFilter;
  sort: SortState | null;
  onXray: (next: HistoryXrayOption) => void;
  onKindFilter: (next: HistoryKindFilter) => void;
  onSort: (next: SortState) => void;
  onOpenReverse: (stockCode: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const changes = useEtfChanges(code, pair);

  const xrayOn = xray === "on";
  const projected = useMemo(
    () => (changes.data?.rows ?? []).map((row) => projectChangeRow(row, xrayOn)),
    [changes.data, xrayOn],
  );
  const visible = useMemo(() => filterChangeRows(projected, kindFilter), [projected, kindFilter]);
  const sorted = useMemo(() => sortRows(visible, sort, CHANGE_ACCESSORS), [visible, sort]);
  const shown = showAll ? sorted : sorted.slice(0, VISIBLE_ROWS);
  const noiseCount = useMemo(() => projected.filter((item) => item.isScaleNoise).length, [projected]);
  if (changes.isPending) return <Loading label="증감을 불러오는 중입니다" />;
  if (changes.isLoadingError) return <Failure what="증감" retry={() => void changes.refetch()} />;
  const { commonScale } = changes.data;
  const segmentedKind: SegmentedKind =
    kindFilter === "buy" || kindFilter === "sell" ? "changed" : kindFilter;

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={xrayOn}
        className="phone-etf-switch-row"
        onClick={() => onXray(xrayOn ? "off" : "on")}
      >
        <span>CU 배율 보정 ({formatScale(commonScale)})</span>
        <span className="phone-etf-switch-pill">{xrayOn ? "켜짐" : "꺼짐"}</span>
      </button>

      {!xrayOn && noiseCount > 0 && (
        <UiNotice tone="warning">
          보정 해제 상태입니다. 유지 종목 {noiseCount}건이 CU 배율 차이로 매수·매도처럼 표시됩니다.
        </UiNotice>
      )}

      <div className="phone-etf-chip-scroll" role="group" aria-label="증감 구분 필터">
        {KIND_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className="phone-etf-chip-btn"
            aria-pressed={segmentedKind === opt.value}
            onClick={() => onKindFilter(opt.value)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <section className="phone-etf-section" aria-label="종목별 증감">
        <p className="phone-etf-sec-meta">
          {pair.before.slice(5)} → {pair.after.slice(5)} · {sorted.length}종목
        </p>
        <PhoneTable<DisplayedChangeRow, ChangeColumnKey>
          flow
          density="compact"
          className="phone-etf-table"
          ariaLabel="종목별 증감 목록"
          emptyTitle="선택한 구분의 종목이 없습니다"
          rows={shown}
          getRowKey={({ row }) => row.code}
          rowData={({ row, kind }) => ({ "data-code": row.code, "data-change": kind })}
          sort={tableSortOf<ChangeColumnKey>(sort)}
          onSortChange={(next) => onSort(sortStateOf(next))}
          onRowClick={({ row }) => onOpenReverse(row.code)}
          columns={[
            {
              key: "name",
              label: "종목",
              sortable: true,
              defaultSort: "asc",
              render: ({ row, isScaleNoise }) => (
                <>
                  <EtfName name={row.name} action="담은 ETF 보기" />
                  {!xrayOn && isScaleNoise && <Badge tone="warning">CU 노이즈</Badge>}
                </>
              ),
            },
            { key: "before", label: "전", numeric: true, sortable: true, width: 74, render: ({ row }) => formatQuantity(row.beforeQuantity) },
            { key: "after", label: "뒤", numeric: true, sortable: true, width: 74, render: ({ row }) => formatQuantity(row.afterQuantity) },
            { key: "change", label: "수량 변화", numeric: true, sortable: true, width: 86, render: ({ kind, change }) => <QuantityChange row={kind} change={change} /> },
          ]}
        />
        {sorted.length > VISIBLE_ROWS && (
          <button
            type="button"
            className="phone-etf-btn"
            aria-expanded={showAll}
            onClick={() => setShowAll(!showAll)}
          >
            {showAll ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sorted.length}개)`}
          </button>
        )}
      </section>
    </>
  );
}

export function HistoryTab({ code, state, onChange, onOpenReverse }: HistoryTabProps) {
  const history = useEtfHistory(code);
  if (history.isPending) return <Loading label="편입 변경을 불러오는 중입니다" />;
  if (history.isLoadingError) return <Failure what="편입 변경" retry={() => void history.refetch()} />;
  const { pairs, firstCollectedOn } = history.data;
  const selected = pairOf(pairs, state.pair);
  if (selected === null) {
    return (
      <Notice title="자료를 받기 시작한 날부터 쌓입니다">
        {firstCollectedOn === null ? "아직 받은 날짜가 없습니다" : `자료 시작일 ${firstCollectedOn}`}
      </Notice>
    );
  }
  const rangePair = fullRangePair(pairs);
  const fullRange = state.fullRange && rangePair !== null;
  const activePair = fullRange && rangePair !== null ? rangePair : { before: selected.before, after: selected.after };

  return (
    <>
      <Timeline
        pairs={pairs}
        selected={selected}
        fullRange={fullRange}
        rangePair={rangePair}
        onPair={(after) => onChange({ ...state, pair: after, fullRange: false })}
        onToggleFullRange={(next) => onChange({ ...state, fullRange: next })}
      />
      <Changes
        key={`${code}:${activePair.before}:${activePair.after}`}
        code={code}
        pair={activePair}
        xray={state.xray}
        kindFilter={state.kind}
        sort={state.order}
        onXray={(next) => onChange({ ...state, xray: next })}
        onKindFilter={(next) => onChange({ ...state, kind: next })}
        onSort={(next) => onChange({ ...state, order: next })}
        onOpenReverse={onOpenReverse}
      />
    </>
  );
}
