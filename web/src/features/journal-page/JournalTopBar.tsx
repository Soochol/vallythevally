import { HistoryStatus, type HistoryStatusProps } from "./HistoryStatus";
import { PageFloat } from "../pages/PageDrop";
import { Segmented } from "../ui/Segmented";
import { Select } from "../menu/Select";
import { formatWon, toneClass } from "./journalEngine";
import { useBandHidden } from "./useBandHidden";
import { useJournalStore } from "./journalStore";
import { OLDEST_PICKABLE_DAY } from "./income/incomeModel";
import { PeriodStep } from "./income/PeriodStep";
import { periodOfRange } from "./pickedPeriod";
import type { DayRange } from "../../journal/realizedSales";
import { useJournalTags } from "./journalTags";
import type { JournalFilterKey, JournalSummary } from "./journalTypes";

const BROKEN_CHOICE = "#broken";

interface Props extends HistoryStatusProps {
  readonly periodLabel: string;
  readonly range: DayRange;
  readonly atToday: boolean;
  readonly today: string;
  readonly symbols: readonly (readonly [string, string])[];
  readonly tokens: readonly { readonly key: JournalFilterKey; readonly label: string }[];
  readonly summary: JournalSummary;
  readonly summaryShown: boolean;
  readonly hasRules: boolean;
}

export function JournalTopBar({
  periodLabel,
  range,
  atToday,
  today,
  symbols,
  tokens,
  summary,
  summaryShown,
  hasRules,
  ...status
}: Props) {
  const period = useJournalStore((s) => s.period);
  const filters = useJournalStore((s) => s.filters);
  const { shownKeys, nameOf } = useJournalTags();
  const tagKeys = filters.tag === null || shownKeys.includes(filters.tag) ? shownKeys : [...shownKeys, filters.tag];
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const setPeriodType = useJournalStore((s) => s.setPeriodType);
  const stepPeriod = useJournalStore((s) => s.stepPeriod);
  const jumpToday = useJournalStore((s) => s.jumpToday);
  const setFilter = useJournalStore((s) => s.setFilter);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const shown: DayRange = [range[0] < today ? range[0] : today, range[1] < today ? range[1] : today];
  const tone = toneClass(summary.net);
  const { header, bandHidden } = useBandHidden(summaryShown);
  return (
    <header ref={header} className="jrn-top">
      <PageFloat>
        <div className="jrn-top-inner" data-private="">
          <Segmented
            label="기간 단위"
            mode="pressed"
            size="sm"
            value={period.type === "range" ? null : period.type}
            options={[
              { value: "day", label: "일" },
              { value: "week", label: "주" },
              { value: "month", label: "월" },
              { value: "year", label: "년" },
              { value: "all", label: "전체" },
            ]}
            onChange={(p) => setPeriodType(p)}
          />
          <PeriodStep
            text={periodLabel}
            picked={shown}
            shown={shown}
            first={OLDEST_PICKABLE_DAY}
            today={today}
            hasPrevious={period.type !== "all"}
            hasNext={period.type !== "all" && !atToday}
            testId="journal-period-label"
            onStep={(dir) => stepPeriod(dir, today)}
            onPick={(picked) => setPeriod(periodOfRange(picked, today))}
          />
          {!atToday && (
            <button type="button" className="jrn-txt-btn" onClick={() => jumpToday(today)}>오늘</button>
          )}
          <Select
            label="종목 거르기"
            className="jrn-select"
            value={filters.sym ?? ""}
            options={[{ value: "", label: "전체 종목" }, ...symbols.map(([code, name]) => ({ value: code, label: name }))]}
            onChange={(next) => setFilter("sym", next === "" ? null : next)}
          />
          <Select
            label="태그 거르기"
            className="jrn-select"
            value={filters.broken !== null ? BROKEN_CHOICE : (filters.tag ?? "")}
            options={[{ value: "", label: "전체 태그" }, ...(hasRules ? [{ value: BROKEN_CHOICE, label: "규칙 어김" }] : []), ...tagKeys.map((key) => ({ value: key, label: `#${nameOf(key)}` }))]}
            onChange={(next) => {
              setFilter("broken", next === BROKEN_CHOICE ? true : null);
              setFilter("tag", next === "" || next === BROKEN_CHOICE ? null : next);
            }}
          />
          <div className="jrn-tokens" aria-label="적용된 조건">
            {tokens.map((tk) => (
              <button key={tk.key} type="button" className="jrn-tok" data-testid={`journal-token-${tk.key}`} onClick={() => clearFilter(tk.key)}>
                <span>{tk.label}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
            {tokens.length > 0 && (
              <button type="button" className="jrn-txt-btn" onClick={() => clearFilter("*")}>초기화</button>
            )}
          </div>
          <span className="jrn-grow" />
          <HistoryStatus {...status} />
          {bandHidden && (
            <div className="jrn-quiet-summary" data-testid="journal-quiet-summary">
              <b className={tone ? `jrn-${tone}` : ""}>{`${formatWon(summary.net)}원`}</b>
            </div>
          )}
        </div>
      </PageFloat>
    </header>
  );
}
