import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useEtfChanges, useEtfHistory } from "../../api/etf";
import type { EtfChangeKind } from "../../api/generated/EtfChangeKind";
import type { EtfChangePair } from "../../api/generated/EtfChangePair";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useSendSymbol } from "../pages/sendSymbol";
import { Badge, type BadgeTone } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Notice as UiNotice } from "../ui/Notice";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { rovingIndex } from "../ui/roving";
import { ControlBar } from "./ControlBar";
import { Failure, Loading, Notice } from "./EtfStates";
import { HelpTip } from "./HelpTip";
import { SortHeader } from "./SortHeader";
import {
  type DisplayedChangeRow,
  type HistoryKindFilter,
  filterChangeRows,
  formatQuantity,
  formatRealChange,
  formatScale,
  fullRangePair,
  pairOf,
  projectChangeRow,
} from "./etfModel";
import type { HistoryUrlState, HistoryXrayOption } from "./etfUrlState";
import { type SortAccessors, type SortState, nextSort, sortRows } from "./tableSort";
import { TableHead } from "../ui/ColHead";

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
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const buttonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const selectedIndex = pairs.findIndex((item) => item === selected);

  useEffect(() => {
    if (fullRange) return;
    const node = buttonsRef.current.get(selected.after);
    if (node !== undefined && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [selected.after, fullRange]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.nativeEvent.isComposing || event.key === "ArrowUp" || event.key === "ArrowDown") return;
    const nextIdx = rovingIndex(index, pairs.length, event.key);
    if (nextIdx === null || nextIdx === index) return;
    event.preventDefault();
    const target = pairs[nextIdx];
    if (target === undefined) return;
    onPair(target.after);
    buttonsRef.current.get(target.after)?.focus();
  };

  if (!desktop) {
    return (
      <section className="phone-etf-card" aria-label="날짜 쌍 타임라인">
        <div className="phone-etf-sec-row">
          <h3 className="phone-etf-sec-title">수집 날짜 · 최근순</h3>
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

  return (
    <section className="etf-card etf-card-wide" aria-label="날짜 쌍 타임라인">
      <div className="etf-card-head">
        <h3 className="page-section-title">수집한 날짜 쌍 · 최근순</h3>
        {rangePair !== null && (
          <Chip pressed={fullRange} onPressedChange={onToggleFullRange}>
            전체 구간 ({rangePair.before} → {rangePair.after})
          </Chip>
        )}
      </div>
      <ol className="etf-timeline">
        {pairs.map((pair, index) => {
          const buys = pair.added + pair.increased;
          const sells = pair.removed + pair.decreased;
          const total = buys + sells;
          const buyPct = total === 0 ? 0 : Math.round((buys / total) * 100);
          const sellPct = total === 0 ? 0 : 100 - buyPct;
          const isSelected = !fullRange && pair === selected;
          const tabIndex = isSelected || (selectedIndex < 0 && index === 0) || (fullRange && index === 0) ? 0 : -1;
          return (
            <li key={pair.after}>
              <button
                ref={(node) => {
                  if (node !== null) buttonsRef.current.set(pair.after, node);
                  else buttonsRef.current.delete(pair.after);
                }}
                type="button"
                tabIndex={tabIndex}
                data-pair={pair.after}
                aria-pressed={isSelected}
                aria-label={`${pair.before}부터 ${pair.after}까지`}
                onClick={() => onPair(pair.after)}
                onKeyDown={(event) => handleKeyDown(event, index)}
              >
                <span className="etf-pair-range">{pair.after.slice(5)}</span>
                <span className="etf-pair-counts">
                  {buys > 0 && <span data-kind="increased">▲{buys}</span>}
                  {sells > 0 && <span data-kind="decreased">▼{sells}</span>}
                  {buys === 0 && sells === 0 && <span className="etf-muted">-</span>}
                </span>
                <span className="etf-pair-bar" aria-hidden="true">
                  <i className="etf-pair-bar-buy" style={{ width: `${buyPct}%` }} />
                  <i className="etf-pair-bar-sell" style={{ width: `${sellPct}%` }} />
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function DivergeBar({ item, maxAbs }: { item: DisplayedChangeRow; maxAbs: number }) {
  if (item.kind === "added") {
    return (
      <div className="etf-diverge-track" aria-hidden="true">
        <span className="etf-diverge-zero" />
        <span className="etf-diverge-bar" data-kind="added" style={{ left: "50%", width: "44%" }} />
      </div>
    );
  }
  if (item.kind === "removed") {
    return (
      <div className="etf-diverge-track" aria-hidden="true">
        <span className="etf-diverge-zero" />
        <span className="etf-diverge-bar" data-kind="removed" style={{ left: "6%", width: "44%" }} />
      </div>
    );
  }
  const value = item.change ?? 0;
  const pct = Math.min(48, (Math.abs(value) / maxAbs) * 48);
  const barWidth = Math.max(item.kind === "unchanged" ? 1 : 3, pct);
  const left = value >= 0 ? 50 : Math.max(0, 50 - barWidth);
  return (
    <div className="etf-diverge-track" aria-hidden="true">
      <span className="etf-diverge-zero" />
      <span
        className="etf-diverge-bar"
        data-kind={item.kind}
        style={{ left: `${left}%`, width: `${barWidth}%` }}
      />
    </div>
  );
}

function ChangeRow({
  item,
  maxAbs,
  xrayOn,
  onPick,
  onOpenReverse,
}: {
  item: DisplayedChangeRow;
  maxAbs: number;
  xrayOn: boolean;
  onPick: (row: DisplayedChangeRow["row"]) => void;
  onOpenReverse: (stockCode: string) => void;
}) {
  const { row, kind, change, isScaleNoise } = item;
  return (
    <tr
      data-code={row.code}
      data-kind={kind}
      data-noise={isScaleNoise ? "true" : undefined}
      onClick={() => onPick(row)}
    >
      <td>
        <span className="etf-stock-cell">
          <button type="button" className="etf-row-name" aria-label={`${row.name} 연동 차트로 보내기`}>
            {row.name}
          </button>
          <span className="etf-row-code">{row.code}</span>
        </span>
      </td>
      <td className="etf-num etf-hide-m">{formatQuantity(row.beforeQuantity)}</td>
      <td className="etf-num etf-hide-m">{formatQuantity(row.afterQuantity)}</td>
      <td className="etf-diverge-cell etf-hide-s">
        <DivergeBar item={item} maxAbs={maxAbs} />
      </td>
      <td className="etf-num" data-direction={kind === "increased" ? "up" : kind === "decreased" ? "down" : "flat"}>
        {change === null ? "-" : formatRealChange(change)}
      </td>
      <td>
        <span className="etf-kind-cell">
          <Badge tone={KIND_TONE[kind]}>{KIND_LABEL[kind]}</Badge>
          {!xrayOn && isScaleNoise && <Badge tone="warning">CU 노이즈</Badge>}
        </span>
      </td>
      <td className="etf-num">
        <span className="etf-row-actions">
          <button
            type="button"
            className="btn btn-sm"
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
  onSort: (key: string) => void;
  onOpenReverse: (stockCode: string) => void;
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [showAll, setShowAll] = useState(false);
  const changes = useEtfChanges(code, pair);
  const send = useSendSymbol();

  const xrayOn = xray === "on";
  const projected = useMemo(
    () => (changes.data?.rows ?? []).map((row) => projectChangeRow(row, xrayOn)),
    [changes.data, xrayOn],
  );
  const visible = useMemo(() => filterChangeRows(projected, kindFilter), [projected, kindFilter]);
  const sorted = useMemo(() => sortRows(visible, sort, CHANGE_ACCESSORS), [visible, sort]);
  const shown = showAll ? sorted : sorted.slice(0, VISIBLE_ROWS);
  const noiseCount = useMemo(() => projected.filter((item) => item.isScaleNoise).length, [projected]);
  const maxAbs = useMemo(
    () => Math.max(0.25, ...projected.map((item) => Math.abs(item.change ?? 0))),
    [projected],
  );

  if (changes.isPending) return <Loading label="증감을 불러오는 중입니다" />;
  if (changes.isError) return <Failure what="증감" retry={() => void changes.refetch()} />;
  const { commonScale } = changes.data;
  const segmentedKind: SegmentedKind =
    kindFilter === "buy" || kindFilter === "sell" ? "changed" : kindFilter;

  if (!desktop) {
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

  return (
    <>
      <ControlBar
        label="편입 변경 조건"
        xray={xray}
        meta={
          <>
            <span>
              {pair.before} → {pair.after} · 공통 배율{" "}
              <span className="etf-scale">{formatScale(commonScale)}</span>
            </span>
            <HelpTip
              label="실질 증감 설명"
              text="실질 증감 = (뒤 ÷ 앞) ÷ 공통 배율 − 1. ±1% 이내는 유지입니다. 공시된 바스켓의 차이이며 실제 체결 내역이 아닙니다."
            />
          </>
        }
        below={
          !xrayOn && noiseCount > 0 ? (
            <UiNotice tone="warning">
              보정 해제 상태입니다. 유지 종목 {noiseCount}건이 CU 배율 차이로 매수·매도처럼 표시됩니다.
            </UiNotice>
          ) : undefined
        }
      >
        <Switch
          label="CU 배율 보정"
          size="sm"
          checked={xrayOn}
          onChange={(checked) => onXray(checked ? "on" : "off")}
        />
        <span className="etf-controls-sep" aria-hidden="true" />
        <Segmented
          label="증감 구분 필터"
          mode="pressed"
          size="sm"
          className="etf-seg-inline"
          options={KIND_OPTIONS}
          value={segmentedKind}
          onChange={onKindFilter}
        />
      </ControlBar>
      <section className="etf-card etf-card-wide" aria-label="종목별 증감">
        <div className="etf-card-head">
          <h3 className="page-section-title">종목별 증감 · {sorted.length}종목</h3>
          <span className="etf-table-hint">행 클릭: 연동 차트로 보내기</span>
        </div>
        <div className="etf-table-wrap">
          <table className="etf-table" aria-label="종목별 증감 표">
            <TableHead data-surface="page">
              <tr>
                <SortHeader columnKey="name" label="종목" sort={sort} onSort={onSort} />
                <SortHeader columnKey="before" label="앞 CU당 수량" sort={sort} onSort={onSort} numeric hide="m" />
                <SortHeader columnKey="after" label="뒤 CU당 수량" sort={sort} onSort={onSort} numeric hide="m" />
                <th scope="col" className="etf-diverge-head etf-hide-s">변화 막대</th>
                <SortHeader
                  columnKey="change"
                  label={xrayOn ? "실질 증감" : "원본 변화"}
                  sort={sort}
                  onSort={onSort}
                  numeric
                />
                <SortHeader columnKey="kind" label="구분" sort={sort} onSort={onSort} />
                <th scope="col" className="etf-num">동작</th>
              </tr>
            </TableHead>
            <tbody>
              {shown.length === 0 ? (
                <tr className="etf-empty-row">
                  <td colSpan={7}>선택한 구분의 종목이 없습니다</td>
                </tr>
              ) : (
                shown.map((item) => (
                  <ChangeRow
                    key={item.row.code}
                    item={item}
                    maxAbs={maxAbs}
                    xrayOn={xrayOn}
                    onPick={(picked) => send({ code: picked.code, name: picked.name })}
                    onOpenReverse={onOpenReverse}
                  />
                ))
              )}
            </tbody>
          </table>
          {sorted.length > VISIBLE_ROWS && (
            <button
              type="button"
              className="btn etf-show-all"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
            >
              {showAll ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sorted.length}개)`}
            </button>
          )}
        </div>
      </section>
    </>
  );
}

export function HistoryTab({ code, state, onChange, onOpenReverse }: HistoryTabProps) {
  const history = useEtfHistory(code);
  if (history.isPending) return <Loading label="편입 변경을 불러오는 중입니다" />;
  if (history.isError) return <Failure what="편입 변경" retry={() => void history.refetch()} />;
  const { pairs, firstCollectedOn } = history.data;
  const selected = pairOf(pairs, state.pair);
  if (selected === null) {
    return (
      <Notice title="수집을 시작한 날부터 쌓입니다">
        {firstCollectedOn === null ? "아직 수집한 날짜가 없습니다" : `첫 수집일 ${firstCollectedOn}`}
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
        onSort={(key) => onChange({ ...state, order: nextSort(state.order, key) })}
        onOpenReverse={onOpenReverse}
      />
    </>
  );
}
