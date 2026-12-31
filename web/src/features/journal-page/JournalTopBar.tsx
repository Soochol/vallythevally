import { HistoryStatus, type HistoryStatusProps } from "./HistoryStatus";
import { PageFloat } from "../pages/PageDrop";
import { Segmented } from "../ui/Segmented";
import { Select } from "../menu/Select";
import { formatWon, toneClass } from "./journalEngine";
import { useBandHidden } from "./useBandHidden";
import { useJournalStore } from "./journalStore";
import { DEFAULT_TAGS, type JournalFilterKey, type JournalSummary } from "./journalTypes";

interface Props extends HistoryStatusProps {
  readonly periodLabel: string;
  readonly atToday: boolean;
  readonly today: string;
  readonly symbols: readonly (readonly [string, string])[];
  readonly tokens: readonly { readonly key: JournalFilterKey; readonly label: string }[];
  readonly summary: JournalSummary;
  readonly reviewedCount: number;
  readonly tradeCount: number;
}

export function JournalTopBar({
  periodLabel,
  atToday,
  today,
  symbols,
  tokens,
  summary,
  reviewedCount,
  tradeCount,
  ...status
}: Props) {
  const period = useJournalStore((s) => s.period);
  const filters = useJournalStore((s) => s.filters);
  const quick = useJournalStore((s) => s.quick);
  const setPeriodType = useJournalStore((s) => s.setPeriodType);
  const stepPeriod = useJournalStore((s) => s.stepPeriod);
  const jumpToday = useJournalStore((s) => s.jumpToday);
  const setFilter = useJournalStore((s) => s.setFilter);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const setQuick = useJournalStore((s) => s.setQuick);
  const tone = toneClass(summary.net);
  const left = tradeCount - reviewedCount;
  const { header, bandHidden } = useBandHidden();
  return (
    <header ref={header} className="jrn-top">
      <PageFloat>
        <div className="jrn-top-inner" data-private="">
          <Segmented
            label="기간 단위"
            mode="pressed"
            size="sm"
            value={period.type}
            options={[
              { value: "day", label: "일" },
              { value: "week", label: "주" },
              { value: "month", label: "월" },
              { value: "year", label: "년" },
              { value: "all", label: "전체" },
            ]}
            onChange={(p) => setPeriodType(p)}
          />
          <div className="jrn-step">
            <button type="button" className="jrn-icon-btn" aria-label="이전 기간" disabled={period.type === "all"} onClick={() => stepPeriod(-1, today)}>
              ‹
            </button>
            <span className="jrn-step-label" data-testid="journal-period-label">{periodLabel}</span>
            <button type="button" className="jrn-icon-btn" aria-label="다음 기간" disabled={period.type === "all" || atToday} onClick={() => stepPeriod(1, today)}>
              ›
            </button>
            {!atToday && (
              <button type="button" className="jrn-txt-btn" onClick={() => jumpToday(today)}>오늘</button>
            )}
          </div>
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
            value={filters.tag ?? ""}
            options={[{ value: "", label: "전체 태그" }, ...DEFAULT_TAGS.map((tg) => ({ value: tg, label: `#${tg}` }))]}
            onChange={(next) => setFilter("tag", next === "" ? null : next)}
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
          {tradeCount > 0 && (
            <div className="jrn-progress" data-testid="journal-review-progress">
              <span>{`복기 ${reviewedCount}/${tradeCount}`}</span>
              <progress max={tradeCount} value={reviewedCount} aria-label="복기한 매매" />
              {left > 0 ? (
                <button type="button" className="jrn-txt-btn" aria-pressed={quick === "unreviewed"} onClick={() => setQuick(quick === "unreviewed" ? "all" : "unreviewed")}>
                  남은 것만
                </button>
              ) : (
                <span className="jrn-mute">모두 마침</span>
              )}
            </div>
          )}
        </div>
      </PageFloat>
    </header>
  );
}
