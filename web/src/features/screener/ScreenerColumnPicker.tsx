import { useMemo, useRef, useState } from "react";
import type { Condition } from "../../api/generated/Condition";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import {
  isMinutePeriod,
  isRankColumn,
  kstDateFromUnix,
  RANK_COLUMN,
  SCREENER_COLUMN_LABEL,
  SCREENER_EXTRA_COLUMNS,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { toggledColumn, useScreenerStore } from "../../stores/screener";
import { endSettingPeek, peekSetting, type ScreenerColumnPrefs, usePeeked } from "../../stores/settingsPeek";
import { SlidersIcon } from "../../ui/icons";
import { fitByPriority } from "../list/fitByPriority";
import { NarrowHiddenTag } from "../list/NarrowHidden";
import { LIST_COLUMN_GAP, LIST_MARK_WIDTH, LIST_PRICE_WIDTH } from "../list/listRow";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropPills, DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { TextButton } from "../ui/WindowRows";

export const SCREENER_EXTRA_WIDTH: Record<ScreenerExtraColumn, number> = {
  rankTradedValue: 76,
  rankVolume: 76,
  rankGain: 76,
  rankLoss: 76,
  tradedMillionWon: 64,
  programNetMillionWon: 64,
  whaleNetMillionWon: 64,
  viCount: 32,
  matchedDate: 54,
};

export const SCREENER_NAME_MIN = 52;
const BASE_ROW_FONT_PX = 14;

export type MatchedColumnSpan = "day" | "minute" | "minuteWithYear";

export function matchedColumnSpan(rows: readonly ScreenerRow[], asOf: ScreenerResult["asOf"], minuteConditions: boolean): MatchedColumnSpan {
  const asOfYear = asOf.slice(0, 4);
  if (rows.some((row) => row.matchedAt !== undefined && kstDateFromUnix(row.matchedAt).slice(0, 4) !== asOfYear)) return "minuteWithYear";
  return minuteConditions || rows.some((row) => row.matchedAt !== undefined) ? "minute" : "day";
}

export const MINUTE_MATCH_WIDTH = 72;
export const MINUTE_PREV_YEAR_MATCH_WIDTH = 112;

export function screenerColumnWidth(column: ScreenerExtraColumn, matched: MatchedColumnSpan, rowFontPx: number): number {
  if (column === "matchedDate" && matched !== "day") return matched === "minuteWithYear" ? MINUTE_PREV_YEAR_MATCH_WIDTH : MINUTE_MATCH_WIDTH;
  return Math.ceil(SCREENER_EXTRA_WIDTH[column] * Math.max(1, rowFontPx / BASE_ROW_FONT_PX));
}

export interface ScreenerFitMetrics {
  readonly edgePx: number;
  readonly rowFontPx: number;
  readonly matched: MatchedColumnSpan;
  readonly conditionColumnPx?: number;
}

export const screenerBaseWidth = (edgePx: number, conditionColumnPx: number): number =>
  edgePx * 2 + LIST_MARK_WIDTH + LIST_COLUMN_GAP + SCREENER_NAME_MIN + LIST_COLUMN_GAP + LIST_PRICE_WIDTH + (conditionColumnPx > 0 ? conditionColumnPx + LIST_COLUMN_GAP : 0);

export function fitScreenerColumns(chosen: readonly ScreenerExtraColumn[], width: number, { edgePx, rowFontPx, matched, conditionColumnPx = 0 }: ScreenerFitMetrics): readonly ScreenerExtraColumn[] {
  if (width <= 0) return chosen;
  const baseWidth = screenerBaseWidth(edgePx, conditionColumnPx);
  const extraWidth = (kept: readonly ScreenerExtraColumn[]) => kept.reduce((sum, column) => sum + screenerColumnWidth(column, matched, rowFontPx) + LIST_COLUMN_GAP, 0);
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

export function useShownColumnPrefs(): ScreenerColumnPrefs {
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const showBars = useScreenerStore((s) => s.showBars);
  const saved = useMemo(() => ({ extraColumns, hiddenAutoColumns, showBars }), [extraColumns, hiddenAutoColumns, showBars]);
  return usePeeked("screenerColumns", saved);
}

export const isPairRowColumn = (column: ScreenerExtraColumn): boolean => column === "tradedMillionWon";

const NO_HIDDEN: readonly ScreenerExtraColumn[] = [];

export function ScreenerColumnPicker({ conditions, hidden = NO_HIDDEN, minute = false, pairRows = false }: { conditions: readonly Condition[]; hidden?: readonly ScreenerExtraColumn[]; minute?: boolean; pairRows?: boolean }) {
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const showBars = useScreenerStore((s) => s.showBars);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  const auto = autoScreenerColumns(conditions);
  const hasMinuteMatch = minute || conditions.some((condition) => "period" in condition && isMinutePeriod(condition.period));
  const active = activeScreenerColumns(conditions, extraColumns, hiddenAutoColumns);
  const choices = SCREENER_EXTRA_COLUMNS.filter((column) => (!isRankColumn(column) || auto.has(column)) && !(pairRows && isPairRowColumn(column)));
  const customized = extraColumns.some((column) => choices.includes(column)) || hiddenAutoColumns.length > 0 || !showBars;
  const store = useScreenerStore.getState();

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-chart-control
        className={`icon-btn flex-none phone:h-11 phone:w-11 ${open || customized ? "text-text" : ""}`}
        title="보일 열 고르기"
        aria-label="조건검색 열 설정"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <SlidersIcon size={14} />
      </button>
      {open && (
        <SettingsDrop
          anchor={trigger}
          label="조건검색 열 설정"
          nearOpener
          onClose={() => setOpen(false)}
          footer={customized ? <TextButton onClick={() => store.resetColumns()}>기본으로</TextButton> : undefined}
        >
          <DropRow label="열" name="조건검색 추가 열">
            <DropPills>
              {choices.map((column) => {
                const isAuto = auto.has(column);
                return (
                  <PopToggle
                    key={column}
                    label={column === "matchedDate" && hasMinuteMatch ? "기준 봉" : SCREENER_COLUMN_LABEL[column]}
                    checked={active.includes(column)}
                    meta={hidden.includes(column) ? <NarrowHiddenTag /> : isAuto ? "조건" : undefined}
                    onPeek={(checked) => (checked === null ? endSettingPeek() : peekSetting("screenerColumns", (saved) => ({ ...saved, ...toggledColumn(saved, column, isAuto) })))}
                    onChange={() => store.toggleColumn(column, isAuto)}
                  />
                );
              })}
            </DropPills>
          </DropRow>
          <DropRow label="막대" name="막대">
            <DropPills>
              <PopToggle
                label="비중 강조 바"
                ariaLabel="비중 강조 바 표시"
                checked={showBars}
                onPeek={(checked) => (checked === null ? endSettingPeek() : peekSetting("screenerColumns", (saved) => ({ ...saved, showBars: checked })))}
                onChange={(next) => store.setShowBars(next)}
              />
            </DropPills>
          </DropRow>
        </SettingsDrop>
      )}
    </>
  );
}
