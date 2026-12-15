import { useRef, useState } from "react";
import type { Condition } from "../../api/generated/Condition";
import {
  isMinutePeriod,
  isRankColumn,
  RANK_COLUMN,
  SCREENER_COLUMN_LABEL,
  SCREENER_EXTRA_COLUMNS,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { useScreenerStore } from "../../stores/screener";
import { CheckIcon, SlidersIcon } from "../../ui/icons";
import { fitByPriority } from "../list/fitByPriority";
import { NarrowHiddenTag } from "../list/NarrowHidden";
import { LIST_COLUMN_GAP, LIST_EDGE, LIST_PRICE_WIDTH, LIST_RATE_WIDTH } from "../list/listRow";
import { Popover } from "../../ui/Popover";

export const SCREENER_EXTRA_WIDTH: Record<ScreenerExtraColumn, number> = {
  rankTradedValue: 92,
  rankVolume: 92,
  rankGain: 92,
  rankLoss: 92,
  tradedMillionWon: 64,
  programNetMillionWon: 74,
  whaleNetMillionWon: 74,
  viCount: 44,
  matchedDate: 54,
};

export const MINUTE_MATCH_WIDTH = 72;
export const MINUTE_PREV_YEAR_MATCH_WIDTH = 108;

export function screenerColumnWidth(column: ScreenerExtraColumn, minute = false, hasPrevYearMinute = false): number {
  if (column === "matchedDate") {
    if (hasPrevYearMinute) return MINUTE_PREV_YEAR_MATCH_WIDTH;
    if (minute) return MINUTE_MATCH_WIDTH;
  }
  return SCREENER_EXTRA_WIDTH[column];
}

export function fitScreenerColumns(chosen: readonly ScreenerExtraColumn[], width: number, edgePx = LIST_EDGE): readonly ScreenerExtraColumn[] {
  if (width <= 0) return chosen;
  const baseWidth = edgePx * 2 + 96 + LIST_COLUMN_GAP + LIST_PRICE_WIDTH + LIST_COLUMN_GAP + LIST_RATE_WIDTH;
  const extraWidth = (kept: readonly ScreenerExtraColumn[]) => kept.reduce((sum, column) => sum + SCREENER_EXTRA_WIDTH[column] + LIST_COLUMN_GAP, 0);
  return fitByPriority(chosen, { keepOrder: SCREENER_EXTRA_COLUMNS, fits: (kept) => baseWidth + extraWidth(kept) <= width });
}

export function autoScreenerColumns(conditions: readonly Condition[]): ReadonlySet<ScreenerExtraColumn> {
  const auto = new Set<ScreenerExtraColumn>();
  for (const condition of conditions) {
    if (condition.kind === "rank") auto.add(RANK_COLUMN[condition.by]);
    else if (condition.kind === "program_net_buy") auto.add("programNetMillionWon");
    else if (condition.kind === "whale_net_buy") auto.add("whaleNetMillionWon");
    else if (condition.kind === "vi_triggered") auto.add("viCount");
    if ("period" in condition && isMinutePeriod(condition.period)) auto.add("matchedDate");
  }
  return auto;
}

export function activeScreenerColumns(
  conditions: readonly Condition[],
  extraColumns: readonly ScreenerExtraColumn[],
  hiddenAutoColumns: readonly ScreenerExtraColumn[],
): ScreenerExtraColumn[] {
  const auto = autoScreenerColumns(conditions);
  return SCREENER_EXTRA_COLUMNS.filter((column) =>
    auto.has(column) ? !hiddenAutoColumns.includes(column) : !isRankColumn(column) && extraColumns.includes(column),
  );
}

const NO_HIDDEN: readonly ScreenerExtraColumn[] = [];

export function ScreenerColumnPicker({ conditions, hidden = NO_HIDDEN, minute = false }: { conditions: readonly Condition[]; hidden?: readonly ScreenerExtraColumn[]; minute?: boolean }) {
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const showBars = useScreenerStore((s) => s.showBars);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  const auto = autoScreenerColumns(conditions);
  const hasMinuteMatch = minute || conditions.some((condition) => "period" in condition && isMinutePeriod(condition.period));
  const active = activeScreenerColumns(conditions, extraColumns, hiddenAutoColumns);
  const customized = extraColumns.length > 0 || hiddenAutoColumns.length > 0 || !showBars;
  const store = useScreenerStore.getState();

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-chart-control
        className={`inline-flex h-[var(--ctl-s)] flex-none items-center gap-1 rounded-s px-2 text-xs font-[500] phone:h-11 phone:min-w-11 phone:justify-center phone:px-2 ${
          open || customized
            ? "bg-accent-soft text-accent shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent)_35%,transparent)]"
            : "text-text-2 hover:bg-[var(--hover)] hover:text-text"
        }`}
        title="스크리너 표시 열 설정"
        aria-label="스크리너 열 설정"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <SlidersIcon size={12} />
        <span>열</span>
      </button>
      {open && (
        <Popover
          anchor={trigger}
          placement="bottom"
          role="dialog"
          aria-label="스크리너 열 설정"
          solid
          onClose={() => setOpen(false)}
          className="ui-pop-pad w-[216px] phone:w-[min(280px,calc(100vw-16px))]"
        >
          <div className="ui-pop-head">
            <span className="font-[600] text-text">결과 열 설정</span>
            {customized && (
              <button
                type="button"
                className="ui-pop-sub inline-flex min-h-[var(--ctl-s)] items-center rounded-s px-2 text-text-2 hover:bg-[var(--hover)] hover:text-text phone:min-h-[var(--touch-min)] phone:min-w-[var(--touch-min)] phone:justify-center phone:px-3"
                onClick={() => store.resetColumns()}
              >
                기본으로
              </button>
            )}
          </div>
          <ul className="space-y-0.5" aria-label="스크리너 추가 열">
            {SCREENER_EXTRA_COLUMNS.filter((column) => !isRankColumn(column) || auto.has(column)).map((column) => {
              const isAuto = auto.has(column);
              const checked = active.includes(column);
              return (
                <li key={column}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    className="ui-pop-row w-full rounded-s text-left hover:bg-[var(--hover)]"
                    onClick={() => store.toggleColumn(column, isAuto)}
                  >
                    <span
                      className={`grid size-4 flex-none place-items-center rounded-s border ${
                        checked
                          ? "border-accent bg-accent text-accent-ink"
                          : "border-[var(--line-strong)] bg-transparent text-transparent"
                      }`}
                    >
                      <CheckIcon size={11} />
                    </span>
                    <span className={checked ? "font-[500] text-text" : "text-text-2"}>
                      {column === "matchedDate" && hasMinuteMatch ? "기준 봉" : SCREENER_COLUMN_LABEL[column]}
                    </span>
                    {hidden.includes(column) ? (
                      <NarrowHiddenTag />
                    ) : isAuto ? (
                      <span className="ui-pop-sub ml-auto text-text-3">조건</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-2 border-t border-line-subtle pt-2">
            <button
              type="button"
              role="checkbox"
              aria-checked={showBars}
              className="ui-pop-row w-full rounded-s text-left hover:bg-[var(--hover)]"
              onClick={() => store.setShowBars(!showBars)}
            >
              <span
                className={`grid size-4 flex-none place-items-center rounded-s border ${
                  showBars
                    ? "border-accent bg-accent text-accent-ink"
                    : "border-[var(--line-strong)] bg-transparent text-transparent"
                }`}
              >
                <CheckIcon size={11} />
              </span>
              <span className={showBars ? "font-[500] text-text" : "text-text-2"}>
                비중 강조 바 표시
              </span>
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}
