import { useEffect, useMemo, useState } from "react";
import type { ExecutionForensic } from "../../api/generated/ExecutionForensic";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { TableHead } from "../ui/ColHead";
import { JournalCandleChart } from "./JournalCandleChart";
import { JournalForensicsPanel } from "./JournalForensicsPanel";
import {
  autoTfForTrades,
  dayShortLabel,
  formatCompactWon,
  formatHoldDuration,
  formatMinutes,
  formatPct,
  formatWon,
  resolveNote,
  toneClass,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import { fillOfKey, keyedFills } from "./journalFills";
import { MAX_TAGS_ON_TRADE, useJournalTags } from "./journalTags";
import {
  JOURNAL_TFS,
  type JournalFilters,
  type JournalNote,
  type JournalPeriod,
  type JournalPeriodType,
  type JournalQuickFilter,
  type JournalSort,
  type JournalTf,
  type JournalTrade,
} from "./journalTypes";
import type { NoteSaveState } from "./usePublicJournalNotes";

const PERIOD_TYPE_OPTIONS: readonly { readonly type: JournalPeriodType; readonly label: string }[] = [
  { type: "day", label: "일" },
  { type: "week", label: "주" },
  { type: "month", label: "월" },
  { type: "year", label: "년" },
  { type: "all", label: "전체" },
];

const QUICK_OPTIONS: readonly { readonly id: JournalQuickFilter; readonly label: string }[] = [
  { id: "all", label: "전체" },
  { id: "intraday", label: "당일" },
  { id: "swing", label: "스윙" },
  { id: "scaled", label: "분할" },
];

const SORT_OPTIONS: readonly { readonly id: JournalSort; readonly label: string }[] = [
  { id: "time", label: "시간" },
  { id: "pnl", label: "손익" },
  { id: "ret", label: "수익률" },
];

export interface PhoneJournalPeriodSheetProps {
  readonly open: boolean;
  readonly period: JournalPeriod;
  readonly periodLabel: string;
  readonly isAtToday: boolean;
  readonly afterCost: boolean;
  readonly onClose: () => void;
  readonly onSetPeriodType: (type: JournalPeriodType) => void;
  readonly onStepPeriod: (dir: -1 | 1) => void;
  readonly onJumpToday: () => void;
  readonly onToggleAfterCost: () => void;
}

export function PhoneJournalPeriodSheet({
  open,
  period,
  periodLabel,
  isAtToday,
  afterCost,
  onClose,
  onSetPeriodType,
  onStepPeriod,
  onJumpToday,
  onToggleAfterCost,
}: PhoneJournalPeriodSheetProps) {
  return (
    <PhoneBottomSheet
      open={open}
      ariaLabel="기간 선택"
      title="기간 선택"
      testId="phone-journal-period-sheet"
      onClose={onClose}
    >
      <div className="phone-jrn-sheet-group">
        <span className="phone-jrn-sheet-label">기간 단위</span>
        <div className="phone-jrn-chip-wrap" role="group" aria-label="기간 단위">
          {PERIOD_TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.type}
              type="button"
              className="phone-jrn-opt-btn"
              aria-pressed={period.type === opt.type}
              onClick={() => onSetPeriodType(opt.type)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {period.type !== "all" && (
        <div className="phone-jrn-sheet-group">
          <span className="phone-jrn-sheet-label">기간 이동</span>
          <div className="phone-jrn-stepper">
            <button
              type="button"
              className="phone-jrn-opt-btn"
              aria-label="이전 기간"
              onClick={() => onStepPeriod(-1)}
            >
              <ChevronLeftIcon size={16} />
            </button>
            <span className="phone-jrn-step-text">{periodLabel}</span>
            <button
              type="button"
              className="phone-jrn-opt-btn"
              aria-label="다음 기간"
              disabled={isAtToday}
              onClick={() => onStepPeriod(1)}
            >
              <ChevronRightIcon size={16} />
            </button>
            <button
              type="button"
              className="phone-jrn-opt-btn"
              disabled={isAtToday}
              onClick={onJumpToday}
            >
              오늘
            </button>
          </div>
        </div>
      )}

      <div className="phone-jrn-sheet-group">
        <span className="phone-jrn-sheet-label">손익 기준</span>
        <button
          type="button"
          role="switch"
          aria-checked={afterCost}
          className="phone-jrn-switch-row"
          data-testid="phone-journal-after-cost"
          onClick={onToggleAfterCost}
        >
          <span>수수료·세금 반영</span>
          <span className="phone-jrn-switch-pill">{afterCost ? "세후" : "세전"}</span>
        </button>
      </div>
    </PhoneBottomSheet>
  );
}

export interface PhoneJournalFilterSheetProps {
  readonly open: boolean;
  readonly filters: JournalFilters;
  readonly quick: JournalQuickFilter;
  readonly sort: JournalSort;
  readonly sortDir: 1 | -1;
  readonly symbols: readonly (readonly [string, string])[];
  readonly tags: readonly string[];
  readonly onClose: () => void;
  readonly onSetSymbol: (code: string | null) => void;
  readonly onSetTag: (tag: string | null) => void;
  readonly onSetQuick: (quick: JournalQuickFilter) => void;
  readonly onSetSort: (sort: JournalSort) => void;
  readonly onResetAll: () => void;
}

export function PhoneJournalFilterSheet({
  open,
  filters,
  quick,
  sort,
  sortDir,
  symbols,
  tags,
  onClose,
  onSetSymbol,
  onSetTag,
  onSetQuick,
  onSetSort,
  onResetAll,
}: PhoneJournalFilterSheetProps) {
  const { nameOf } = useJournalTags();
  return (
    <PhoneBottomSheet
      open={open}
      ariaLabel="종목과 태그로 거르기"
      title="필터 · 정렬"
      testId="phone-journal-filter-sheet"
      onClose={onClose}
    >
      <div className="phone-jrn-sheet-group">
        <span className="phone-jrn-sheet-label">종목</span>
        <div className="phone-jrn-chip-wrap" role="group" aria-label="종목 필터">
          <button
            type="button"
            className="phone-jrn-opt-btn"
            aria-pressed={filters.sym === null}
            onClick={() => onSetSymbol(null)}
          >
            전체
          </button>
          {symbols.map(([code, name]) => (
            <button
              key={code}
              type="button"
              className="phone-jrn-opt-btn"
              aria-pressed={filters.sym === code}
              onClick={() => onSetSymbol(filters.sym === code ? null : code)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>

      <div className="phone-jrn-sheet-group">
        <span className="phone-jrn-sheet-label">태그</span>
        <div className="phone-jrn-chip-wrap" role="group" aria-label="태그 필터">
          <button
            type="button"
            className="phone-jrn-opt-btn"
            aria-pressed={filters.tag === null}
            onClick={() => onSetTag(null)}
          >
            전체
          </button>
          {tags.map((tg) => (
            <button
              key={tg}
              type="button"
              className="phone-jrn-opt-btn"
              aria-pressed={filters.tag === tg}
              onClick={() => onSetTag(filters.tag === tg ? null : tg)}
            >
              {`#${nameOf(tg)}`}
            </button>
          ))}
        </div>
      </div>

      <div className="phone-jrn-sheet-group">
        <span className="phone-jrn-sheet-label">당일 · 스윙</span>
        <div className="phone-jrn-chip-wrap" role="group" aria-label="당일과 스윙 구분">
          {QUICK_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="phone-jrn-opt-btn"
              aria-pressed={quick === opt.id}
              onClick={() => onSetQuick(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="phone-jrn-sheet-group">
        <span className="phone-jrn-sheet-label">정렬</span>
        <div className="phone-jrn-chip-wrap" role="group" aria-label="정렬 기준">
          {SORT_OPTIONS.map((opt) => {
            const active = sort === opt.id;
            const arrow = active ? (sortDir === -1 ? " ↓" : " ↑") : "";
            return (
              <button
                key={opt.id}
                type="button"
                className="phone-jrn-opt-btn"
                aria-pressed={active}
                onClick={() => onSetSort(opt.id)}
              >
                {`${opt.label}${arrow}`}
              </button>
            );
          })}
        </div>
      </div>

      <button
        type="button"
        className="phone-jrn-reset-btn"
        data-testid="phone-journal-filter-reset"
        onClick={onResetAll}
      >
        필터 초기화
      </button>
    </PhoneBottomSheet>
  );
}

export interface PhoneJournalTradeSheetProps {
  readonly trade: JournalTrade | null;
  readonly soldAlongside: number;
  readonly today: string;
  readonly afterCost: boolean;
  readonly tfOverride: JournalTf | null;
  readonly notes: Record<string, JournalNote>;
  readonly noteSaveStateOf?: (tradeId: string) => NoteSaveState;
  readonly forensicsItems: readonly ExecutionForensic[];
  readonly forensicsLoading: boolean;
  readonly onClose: () => void;
  readonly onSetTf: (tf: JournalTf) => void;
  readonly onSaveMemo: (trade: JournalTrade, memo: string) => void;
  readonly onToggleTag: (trade: JournalTrade, tag: string) => void;
  readonly onFlushMemo?: () => void;
}

export function PhoneJournalTradeSheet({
  trade,
  soldAlongside,
  today,
  afterCost,
  tfOverride,
  notes,
  noteSaveStateOf,
  forensicsItems,
  forensicsLoading,
  onClose,
  onSetTf,
  onSaveMemo,
  onToggleTag,
  onFlushMemo,
}: PhoneJournalTradeSheetProps) {
  const [highlightKey, setHighlightKey] = useState<string | null>(null);

  useEffect(() => {
    setHighlightKey(null);
  }, [trade?.id]);

  const { shownKeys, nameOf } = useJournalTags();
  const chartTrades = useMemo(() => (trade ? [trade] : []), [trade]);
  const noteSaveState = trade === null ? undefined : noteSaveStateOf?.(trade.id);

  const handleClose = () => {
    onFlushMemo?.();
    onClose();
  };

  const fills = useMemo(() => keyedFills(chartTrades), [chartTrades]);
  const highlightFill = fillOfKey(fills, highlightKey);

  const tradeForensics = useMemo(() => {
    if (trade === null || forensicsItems.length === 0) return [];
    const orderNos = new Set<string>();
    for (const f of trade.buys) orderNos.add(f.orderNo);
    for (const f of trade.sells) orderNos.add(f.orderNo);
    return forensicsItems.filter((item) => orderNos.has(item.orderNo));
  }, [trade, forensicsItems]);

  const activeTf: JournalTf = trade !== null ? (tfOverride ?? autoTfForTrades([trade])) : "3";
  const note = trade !== null ? resolveNote(trade, notes) : null;
  const pnl = trade !== null ? tradePnl(trade, afterCost) : 0;
  const ret = trade !== null ? tradeRetPct(trade, afterCost) : 0;
  const tone = toneClass(pnl);
  const toneCls = tone === "up" ? "phone-jrn-tone-up" : tone === "dn" ? "phone-jrn-tone-dn" : "phone-jrn-tone-flat";

  return (
    <PhoneBottomSheet
      open={trade !== null}
      ariaLabel={trade !== null ? `${trade.name} 거래 상세` : "거래 상세"}
      title={trade?.name}
      testId="phone-journal-trade-sheet"
      onClose={handleClose}
    >
      {trade !== null && (
        <div className="phone-jrn-trade-sheet-body">
          <div className="phone-jrn-trade-meta">
            <span className="phone-jrn-trade-code">
              {`${trade.code} · ${
                trade.held !== undefined
                  ? `${dayShortLabel(trade.entryDay)} ${formatMinutes(trade.entryMin)}에 삼 · 보유 중`
                  : trade.swing
                  ? `${dayShortLabel(trade.entryDay)}–${dayShortLabel(trade.exitDay)}`
                  : `${dayShortLabel(trade.exitDay)} ${formatMinutes(trade.entryMin)}–${formatMinutes(trade.exitMin)}`
              }`}
            </span>
            <span className={`phone-jrn-trade-pnl-pair ${toneCls}`}>
              <b>{`${formatWon(pnl)}원`}</b>
              <span>{formatPct(ret)}</span>
            </span>
          </div>
          {soldAlongside > 0 && <p className="phone-jrn-hero-sub">{`함께 산 ${soldAlongside.toLocaleString("ko-KR")}주는 팔았습니다`}</p>}

          <div className="phone-jrn-tf-row" role="group" aria-label="봉 주기">
            {JOURNAL_TFS.map(({ tf, label }) => (
              <button
                key={tf}
                type="button"
                className="phone-jrn-opt-btn"
                aria-pressed={activeTf === tf}
                onClick={() => onSetTf(tf)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="phone-jrn-chart-box">
            <JournalCandleChart
              trades={chartTrades}
              tf={activeTf}
              today={today}
              afterCost={afterCost}
              highlightFill={highlightFill}
              resetTick={0}
            />
          </div>

          <dl className="phone-jrn-detail-stats">
            <div className="phone-jrn-detail-stat">
              <dt>{trade.held === undefined ? "평단 → 청산" : "평단 → 지금"}</dt>
              <dd>{`${formatWon(trade.avgBuy, false)} → ${formatWon(trade.avgSell, false)}원`}</dd>
            </div>
            {trade.held === undefined && (
              <div className="phone-jrn-detail-stat">
                <dt>보유</dt>
                <dd>{formatHoldDuration(trade)}</dd>
              </div>
            )}
            <div className="phone-jrn-detail-stat">
              <dt>수량 · 금액</dt>
              <dd>{`${trade.qty.toLocaleString("ko-KR")}주 · ${formatCompactWon(trade.buyAmt, false)}`}</dd>
            </div>
            {trade.afterBuy !== null && (
              <div className="phone-jrn-detail-stat">
                <dt>산 뒤 5분 최저, 최고</dt>
                <dd>
                  <span className="phone-jrn-tone-dn">{formatPct(trade.afterBuy.low)}</span>
                  {" / "}
                  <span className="phone-jrn-tone-up">{formatPct(trade.afterBuy.high)}</span>
                </dd>
              </div>
            )}
          </dl>

          <JournalForensicsPanel items={tradeForensics} loading={forensicsLoading} />

          <div className="phone-jrn-sheet-group">
            <span className="phone-jrn-sheet-label">
              {`체결 내역 · 매수 ${trade.buys.length} · 매도 ${trade.sells.length}${
                afterCost && trade.held === undefined ? ` · 비용 ${formatWon(trade.cost, false)}원` : ""
              }`}
            </span>
            <div className="phone-jrn-fills-wrap">
              <table className="phone-jrn-fills-table">
                <TableHead data-surface="phone">
                  <tr>
                    <th>구분</th>
                    <th>시각</th>
                    <th>수량</th>
                    <th>단가</th>
                    <th>금액</th>
                  </tr>
                </TableHead>
                <tbody>
                  {fills.map(({ key, fill, seq, multi }) => (
                    <tr
                      key={`${fill.side}-${fill.orderNo}-${seq}`}
                      tabIndex={0}
                      aria-selected={highlightKey === key}
                      onClick={() => setHighlightKey((prev) => (prev === key ? null : key))}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setHighlightKey((prev) => (prev === key ? null : key));
                        }
                      }}
                    >
                      <td>
                        <span className={fill.side === "sell" ? "phone-jrn-tone-dn" : "phone-jrn-tone-up"}>
                          {`${fill.side === "sell" ? "▼ 매도" : "▲ 매수"}${multi ? seq : ""}`}
                        </span>
                      </td>
                      <td>
                        {fill.day !== trade.exitDay ? `${dayShortLabel(fill.day)} ${fill.timeLabel}` : fill.timeLabel}
                      </td>
                      <td>{fill.qty.toLocaleString("ko-KR")}</td>
                      <td>{formatWon(fill.price, false)}</td>
                      <td>{formatWon(fill.price * fill.qty, false)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="phone-jrn-sheet-group">
            <div className="phone-jrn-trade-meta">
              <label htmlFor="phone-journal-memo-input" className="phone-jrn-sheet-label">
                복기 메모 · 태그
              </label>
              {noteSaveState !== undefined && (
                <span className="phone-jrn-memo-status">
                  {noteSaveState.status === "saving" ? "저장 중" : noteSaveState.status === "saved" ? "저장됨" : ""}
                </span>
              )}
            </div>
            {noteSaveState?.status === "error" && noteSaveState.error !== null && (
              <p className="phone-jrn-memo-error" role="alert">
                {noteSaveState.error}
              </p>
            )}
            <div className="phone-jrn-chip-wrap" role="group" aria-label="복기 태그">
              {shownKeys.map((tg) => {
                const active = note?.tags.includes(tg) ?? false;
                return (
                  <button
                    key={tg}
                    type="button"
                    className="phone-jrn-opt-btn"
                    aria-pressed={active}
                    disabled={!active && (note?.tags.length ?? 0) >= MAX_TAGS_ON_TRADE}
                    onClick={() => onToggleTag(trade, tg)}
                  >
                    {`#${nameOf(tg)}`}
                  </button>
                );
              })}
            </div>
            <textarea
              id="phone-journal-memo-input"
              className="phone-jrn-memo-input"
              data-testid="phone-journal-memo-input"
              placeholder={trade.held === undefined ? "복기 메모" : "왜 샀는지, 어디서 팔지 적어 두세요"}
              value={note?.memo ?? ""}
              onChange={(e) => onSaveMemo(trade, e.target.value)}
              onBlur={() => onFlushMemo?.()}
            />
          </div>
        </div>
      )}
    </PhoneBottomSheet>
  );
}
