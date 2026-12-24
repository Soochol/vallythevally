import { useMemo, useState } from "react";
import { useEtfChanges, useEtfHistory } from "../../api/etf";
import type { EtfChangeKind } from "../../api/generated/EtfChangeKind";
import type { EtfChangePair } from "../../api/generated/EtfChangePair";
import { Badge, type BadgeTone } from "../ui/Badge";
import { Notice as UiNotice } from "../ui/Notice";
import type { SegmentedOption } from "../ui/Segmented";
import { Failure, Loading, Notice } from "./EtfStates";
import {
  type DisplayedChangeRow,
  type HistoryKindFilter,
  filterChangeRows,
  formatRealChange,
  formatScale,
  fullRangePair,
  pairOf,
  projectChangeRow,
} from "./etfModel";
import type { HistoryUrlState, HistoryXrayOption } from "./etfUrlState";
import { type SortAccessors, type SortState, sortRows } from "./tableSort";

const VISIBLE_ROWS = 40;

const KIND_LABEL: Record<EtfChangeKind, string> = {
  added: "편입",
  removed: "편출",
  increased: "늘림",
  decreased: "줄임",
  unchanged: "유지",
};

const KIND_TONE: Record<EtfChangeKind, BadgeTone> = {
  added: "accent",
  removed: "warning",
  increased: "up",
  decreased: "down",
  unchanged: "neutral",
};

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
    <section className="phone-etf-card" aria-label="날짜 쌍 타임라인">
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
                {buys > 0 && <span data-kind="increased">▲{buys}</span>}
                {sells > 0 && <span data-kind="decreased">▼{sells}</span>}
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
  onOpenReverse,
}: {
  code: string;
  pair: { before: string; after: string };
  xray: HistoryXrayOption;
  kindFilter: HistoryKindFilter;
  sort: SortState | null;
  onXray: (next: HistoryXrayOption) => void;
  onKindFilter: (next: HistoryKindFilter) => void;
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

      <section className="phone-etf-card" aria-label="종목별 증감">
        <div className="phone-etf-sec-row">
          <h3 className="phone-etf-sec-title">바뀐 종목 · {sorted.length}종목</h3>
          <span className="phone-etf-sec-meta">
            {pair.before.slice(5)} → {pair.after.slice(5)}
          </span>
        </div>
        {shown.length === 0 ? (
          <Notice title="선택한 구분의 종목이 없습니다" wide={false} />
        ) : (
          <ul className="phone-etf-list" aria-label="종목별 증감 목록">
            {shown.map((item) => {
              const { row, kind, change, isScaleNoise } = item;
              const dir = kind === "increased" ? "up" : kind === "decreased" ? "down" : "flat";
              return (
                <li key={row.code}>
                  <button
                    type="button"
                    className="phone-etf-row-btn"
                    data-code={row.code}
                    data-kind={kind}
                    aria-label={`${row.name} 담은 ETF 보기`}
                    onClick={() => onOpenReverse(row.code)}
                  >
                    <span className="phone-etf-row-main">
                      <span className="phone-etf-row-title">{row.name}</span>
                      <span className="phone-etf-row-sub">
                        <span>{row.code}</span>
                        <Badge tone={KIND_TONE[kind]}>{KIND_LABEL[kind]}</Badge>
                        {!xrayOn && isScaleNoise && <Badge tone="warning">CU 노이즈</Badge>}
                      </span>
                    </span>
                    <span className="phone-etf-row-side">
                      <span className="phone-etf-row-val" data-direction={dir}>
                        {change === null ? KIND_LABEL[kind] : formatRealChange(change)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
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
        onOpenReverse={onOpenReverse}
      />
    </>
  );
}
