import { type KeyboardEvent, useEffect, useMemo } from "react";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Segmented } from "../ui/Segmented";
import {
  allowedPeriodGrains,
  buildPeriodPnlRows,
  computePeriodRange,
  formatCompactWon,
  formatPct,
  formatWon,
  toneClass,
} from "./journalEngine";
import type { OpenSale } from "./realizedTrades";
import { useJournalStore } from "./journalStore";
import { periodLabel } from "./pickedPeriod";
import type {
  JournalPeriod,
  JournalPeriodGrain,
  JournalSummary,
  JournalTrade,
  PeriodOptionalColumn,
  PeriodRowFlag,
  PeriodSortKey,
  PeriodTableRow,
} from "./journalTypes";
import { type HeadSort, SortHead, TableHead } from "../ui/ColHead";

interface SparklineProps {
  readonly values: readonly number[];
  readonly width: number;
  readonly height: number;
  readonly className?: string;
}

export function PeriodSparkline({ values, width, height, className = "jrn-spark-svg" }: SparklineProps) {
  if (values.length < 2) {
    return <svg className={className} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" />;
  }
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo || 1;
  const xAt = (i: number) => (i / (values.length - 1)) * (width - 2) + 1;
  const yAt = (v: number) => height - 2 - ((v - lo) / span) * (height - 4);
  const path = values
    .map((v, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`)
    .join("");
  const last = values[values.length - 1] ?? 0;
  const stroke = last > 0 ? "var(--up)" : last < 0 ? "var(--down)" : "var(--text-3)";
  return (
    <svg className={className} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <line
        x1="0"
        x2={width}
        y1={yAt(0).toFixed(1)}
        y2={yAt(0).toFixed(1)}
        stroke="var(--line-strong)"
        strokeDasharray="2 2"
      />
      <path d={path} fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

type PeriodBaseColumn = Exclude<PeriodSortKey, "time" | PeriodOptionalColumn>;

type PeriodColumnDef =
  | { readonly key: PeriodBaseColumn; readonly label: string; readonly base: true }
  | { readonly key: PeriodOptionalColumn; readonly label: string; readonly base: false };

const PERIOD_COLUMNS: readonly PeriodColumnDef[] = [
  { key: "n", label: "거래", base: true },
  { key: "win", label: "승률", base: true },
  { key: "buy", label: "매수금액", base: true },
  { key: "sell", label: "매도금액", base: true },
  { key: "cost", label: "수수료·세금", base: false },
  { key: "pnl", label: "실현손익", base: true },
  { key: "ret", label: "수익률", base: true },
  { key: "cum", label: "누적손익", base: false },
  { key: "rr", label: "손익비", base: false },
  { key: "avg", label: "평균 수익/손실", base: false },
  { key: "mdd", label: "최대 낙폭", base: false },
];

const OPTIONAL_COLUMNS: readonly { readonly key: PeriodOptionalColumn; readonly label: string }[] = [
  { key: "cost", label: "수수료·세금" },
  { key: "cum", label: "누적손익" },
  { key: "rr", label: "손익비" },
  { key: "avg", label: "평균 수익/손실" },
  { key: "mdd", label: "최대 낙폭" },
];

const GRAIN_OPTIONS: readonly { readonly value: JournalPeriodGrain; readonly label: string }[] = [
  { value: "day", label: "일별" },
  { value: "week", label: "주별" },
  { value: "month", label: "월별" },
  { value: "year", label: "년별" },
];

const GRAIN_TIME_HEAD: Record<JournalPeriodGrain, string> = {
  day: "일",
  week: "주",
  month: "월",
  year: "년",
};

const DRILL_HINT: Record<JournalPeriodGrain, string> = {
  year: "행을 누르면 그 해의 월별 손익을 봅니다",
  month: "행을 누르면 그 달의 주별 손익을 봅니다",
  week: "행을 누르면 그 주의 일별 손익을 봅니다",
  day: "행을 누르면 그날 매매를 복기합니다",
};

const FLAG_LABEL: Record<PeriodRowFlag, string> = {
  live: "진행 중",
  partial: "일부",
};

function DivergingBar({ value, maxAbs, className }: { readonly value: number; readonly maxAbs: number; readonly className: string }) {
  const widthPct = maxAbs > 0 ? (Math.abs(value) / maxAbs) * 50 : 0;
  const leftPct = value >= 0 ? 50 : 50 - widthPct;
  const tone = toneClass(value);
  return (
    <span className={className} aria-hidden="true">
      {widthPct > 0 && (
        <i
          className={tone ? `jrn-psec-bar-${tone}` : ""}
          style={{ left: `${leftPct.toFixed(1)}%`, width: `${widthPct.toFixed(1)}%` }}
        />
      )}
    </span>
  );
}

interface Props {
  readonly allTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly sales: readonly OpenSale[];
  readonly counting: boolean;
  readonly summary: JournalSummary;
  readonly range: readonly [string, string];
  readonly today: string;
  readonly onJumpToPeriod: (period: JournalPeriod) => void;
}

export function PeriodPnlSection({
  allTrades,
  filteredTrades,
  sales,
  counting,
  summary,
  range,
  today,
  onJumpToPeriod,
}: Props) {
  const period = useJournalStore((s) => s.period);
  const afterCost = useJournalStore((s) => s.afterCost);
  const periodGrain = useJournalStore((s) => s.periodGrain);
  const periodDrillStack = useJournalStore((s) => s.periodDrillStack);
  const periodSortKey = useJournalStore((s) => s.periodSortKey);
  const periodSortDir = useJournalStore((s) => s.periodSortDir);
  const periodShowEmpty = useJournalStore((s) => s.periodShowEmpty);
  const periodOptionalCols = useJournalStore((s) => s.periodOptionalCols);
  const periodCollapsed = useJournalStore((s) => s.periodCollapsed);

  const setPeriodGrain = useJournalStore((s) => s.setPeriodGrain);
  const drillPeriodRow = useJournalStore((s) => s.drillPeriodRow);
  const popPeriodDrillTo = useJournalStore((s) => s.popPeriodDrillTo);
  const popPeriodDrillOne = useJournalStore((s) => s.popPeriodDrillOne);
  const togglePeriodSort = useJournalStore((s) => s.togglePeriodSort);
  const togglePeriodOptionalCol = useJournalStore((s) => s.togglePeriodOptionalCol);
  const togglePeriodShowEmpty = useJournalStore((s) => s.togglePeriodShowEmpty);
  const togglePeriodCollapsed = useJournalStore((s) => s.togglePeriodCollapsed);

  const allowedGrains = useMemo(() => allowedPeriodGrains(period.type), [period.type]);
  const effectiveGrain: JournalPeriodGrain = allowedGrains.includes(periodGrain)
    ? periodGrain
    : allowedGrains[allowedGrains.length - 1] ?? "day";

  const rows = useMemo(
    () =>
      buildPeriodPnlRows({
        trades: filteredTrades,
        sales,
        periodType: period.type,
        grain: effectiveGrain,
        range,
        today,
        afterCost,
        showEmpty: periodShowEmpty,
        sortKey: periodSortKey,
        sortDir: periodSortDir,
      }),
    [filteredTrades, sales, period.type, effectiveGrain, range, today, afterCost, periodShowEmpty, periodSortKey, periodSortDir],
  );

  const visibleCols = useMemo(
    () => PERIOD_COLUMNS.filter((c) => c.base || periodOptionalCols.includes(c.key)),
    [periodOptionalCols],
  );

  const maxAbs = useMemo(() => Math.max(1, ...rows.map((r) => Math.abs(r.summary.net))), [rows]);
  const activeRowCount = useMemo(() => rows.filter((r) => r.summary.sellAmt > 0).length, [rows]);

  useEffect(() => {
    if (periodDrillStack.length === 0) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      if (e.key !== "Backspace" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (target instanceof Element && target.matches("textarea, input, select")) return;
      e.preventDefault();
      popPeriodDrillOne();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [periodDrillStack.length, popPeriodDrillOne]);

  const activateRow = (row: PeriodTableRow) => {
    if (effectiveGrain === "day") {
      onJumpToPeriod({ type: "day", anchor: row.anchorDay });
      return;
    }
    drillPeriodRow(row.anchorDay);
  };

  const onRowKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, row: PeriodTableRow) => {
    if (e.key === "Enter" && e.target === e.currentTarget) {
      e.preventDefault();
      activateRow(row);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const sibling =
        e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
      if (sibling instanceof HTMLElement) sibling.focus();
    }
  };

  const directionOf = (key: PeriodSortKey): HeadSort | null =>
    periodSortKey !== key ? null : periodSortDir < 0 ? "descending" : "ascending";

  const countText = (count: number): string => (counting ? "—" : `${count}건`);
  const winText = (s: JournalSummary): string => (s.count > 0 ? `${s.winRate.toFixed(0)}%` : "—");

  const renderMetricCell = (
    colKey: Exclude<PeriodSortKey, "time">,
    s: JournalSummary,
    row: PeriodTableRow | null,
  ) => {
    switch (colKey) {
      case "n":
        return (
          <td key={colKey}>
            {countText(s.count)}
            {!counting && s.swingCount > 0 && <span className="jrn-psec-cell-sub">{` · 스윙 ${s.swingCount}`}</span>}
          </td>
        );
      case "win":
        return (
          <td key={colKey} className="jrn-sub">
            {!counting && s.count > 0 ? (
              <>
                {`${s.winRate.toFixed(0)}%`}
                <span className="jrn-psec-cell-sub">{` ${s.wins}/${s.losses}`}</span>
              </>
            ) : (
              "—"
            )}
          </td>
        );
      case "buy":
        return (
          <td key={colKey} className="jrn-sub">
            {formatWon(s.buyAmt, false)}
          </td>
        );
      case "sell":
        return (
          <td key={colKey} className="jrn-sub">
            {formatWon(s.sellAmt, false)}
          </td>
        );
      case "cost":
        return (
          <td key={colKey} className="jrn-sub">
            {afterCost ? formatWon(s.cost, false) : <span className="jrn-mute">제외</span>}
          </td>
        );
      case "pnl": {
        const tone = toneClass(s.net);
        return (
          <td key={colKey}>
            <span className="jrn-psec-pnl-cell">
              <b className={tone ? `jrn-${tone}` : ""}>{formatWon(s.net)}</b>
              {row !== null ? (
                <DivergingBar value={s.net} maxAbs={maxAbs} className="jrn-psec-dbar" />
              ) : (
                <span className="jrn-psec-dbar jrn-psec-dbar-spacer" aria-hidden="true" />
              )}
            </span>
          </td>
        );
      }
      case "ret": {
        const tone = toneClass(s.retPct);
        return (
          <td key={colKey} className={tone ? `jrn-${tone}` : ""}>
            {s.buyAmt > 0 ? formatPct(s.retPct) : "—"}
          </td>
        );
      }
      case "cum": {
        if (row === null) {
          const tone = toneClass(s.net);
          return (
            <td key={colKey} className={tone ? `jrn-${tone}` : ""}>
              {formatWon(s.net)}
            </td>
          );
        }
        const tone = toneClass(row.cumPnl);
        return (
          <td key={colKey}>
            <span className="jrn-psec-cum-cell">
              <PeriodSparkline values={row.spark} width={70} height={20} className="jrn-psec-spark" />
              <span className={tone ? `jrn-${tone}` : ""}>{formatCompactWon(row.cumPnl)}</span>
            </span>
          </td>
        );
      }
      case "rr":
        return (
          <td key={colKey} className="jrn-sub">
            {!counting && s.count > 0 ? s.rr.toFixed(2) : "—"}
          </td>
        );
      case "avg":
        return (
          <td key={colKey} className="jrn-sub">
            <span className="jrn-up">{!counting && s.wins > 0 ? formatCompactWon(s.avgWin) : "—"}</span>
            {" / "}
            <span className="jrn-dn">{!counting && s.losses > 0 ? formatCompactWon(s.avgLoss) : "—"}</span>
          </td>
        );
      case "mdd":
        return (
          <td key={colKey} className="jrn-sub jrn-dn">
            {!counting && s.mdd < 0 ? formatCompactWon(s.mdd) : "—"}
          </td>
        );
      default: {
        const _exhaustive: never = colKey;
        return _exhaustive;
      }
    }
  };

  const totalTone = toneClass(summary.net);
  const totalRetTone = toneClass(summary.retPct);

  return (
    <section className="jrn-psec" aria-label="기간별 손익" data-testid="period-pnl-section">
      <div className="jrn-psec-head">
        <div className="jrn-psec-title-wrap">
          <h4 className="page-section-title">기간별 손익</h4>
          {period.type === "all" && (
            <Badge tone="neutral" size="xs" className="jrn-all-note-badge">
              최근 365일 + 저장분
            </Badge>
          )}
        </div>
        <nav className="jrn-psec-crumbs" aria-label="드릴다운 경로" data-testid="period-pnl-crumbs">
          {periodDrillStack.map((entry, idx) => {
            const entryRange = computePeriodRange(entry.period, allTrades, today);
            return (
              <span key={`${entry.period.type}-${entry.period.anchor}-${idx}`} className="jrn-psec-crumb-item">
                <button
                  type="button"
                  className="jrn-psec-crumb-btn"
                  data-testid={`period-pnl-crumb-${idx}`}
                  onClick={() => popPeriodDrillTo(idx)}
                >
                  {periodLabel(entry.period, entryRange, today)}
                </button>
                <span aria-hidden="true">›</span>
              </span>
            );
          })}
          <b>{periodLabel(period, range, today)}</b>
          {periodDrillStack.length > 0 && (
            <button
              type="button"
              className="jrn-psec-crumb-btn"
              aria-label="한 단계 위"
              title="한 단계 위 (Backspace)"
              data-testid="period-pnl-up"
              onClick={popPeriodDrillOne}
            >
              ⤺
            </button>
          )}
        </nav>
        <span className="jrn-grow" />
        <Segmented
          label="기간 묶음 단위"
          mode="pressed"
          size="sm"
          value={effectiveGrain}
          options={GRAIN_OPTIONS.map((opt) => ({
            value: opt.value,
            label: opt.label,
            disabled: !allowedGrains.includes(opt.value),
          }))}
          onChange={setPeriodGrain}
        />
        <button
          type="button"
          className="jrn-txt-btn"
          aria-expanded={!periodCollapsed}
          data-testid="period-pnl-collapse"
          onClick={togglePeriodCollapsed}
        >
          {periodCollapsed ? "펼치기 ▾" : "접기 ▴"}
        </button>
      </div>

      {!periodCollapsed && (
        <>
          <div className="jrn-psec-subhead">
            <span className="jrn-psec-sub-label">열</span>
            <div className="jrn-psec-chips" role="group" aria-label="표시 열 및 옵션">
              {OPTIONAL_COLUMNS.map((col) => (
                <Chip
                  key={col.key}
                  size="xs"
                  pressed={periodOptionalCols.includes(col.key)}
                  data-testid={`period-pnl-col-${col.key}`}
                  className="jrn-psec-chip"
                  onPressedChange={() => togglePeriodOptionalCol(col.key)}
                >
                  {col.label}
                </Chip>
              ))}
              <Chip
                size="xs"
                pressed={periodShowEmpty}
                data-testid="period-pnl-empty-toggle"
                className="jrn-psec-chip"
                onPressedChange={togglePeriodShowEmpty}
              >
                빈 기간 표시
              </Chip>
            </div>
            <span className="jrn-grow" />
            <span className="jrn-psec-hint">{DRILL_HINT[effectiveGrain]}</span>
          </div>

          {rows.length === 0 ? (
            <div className="jrn-psec-empty" data-testid="period-pnl-empty">
              이 기간에 청산한 거래가 없습니다
            </div>
          ) : (
            <>
              <div className="jrn-psec-tbl">
                <table>
                  <TableHead data-surface="page">
                    <tr>
                      <SortHead
                        direction={directionOf("time")}
                        onSort={() => togglePeriodSort("time")}
                        buttonProps={{ className: "jrn-psec-sort-btn", "data-testid": "period-pnl-sort-time" }}
                      >
                        {GRAIN_TIME_HEAD[effectiveGrain]}
                      </SortHead>
                      {visibleCols.map((col) => (
                        <SortHead
                          key={col.key}
                          align="end"
                          direction={directionOf(col.key)}
                          onSort={() => togglePeriodSort(col.key)}
                          buttonProps={{ className: "jrn-psec-sort-btn", "data-testid": `period-pnl-sort-${col.key}` }}
                        >
                          {col.label}
                        </SortHead>
                      ))}
                      <th />
                    </tr>
                  </TableHead>
                  <tbody>
                    {rows.map((row) => (
                      <tr
                        key={row.key}
                        tabIndex={0}
                        className={row.summary.sellAmt === 0 ? "jrn-psec-empty-row" : undefined}
                        data-testid={`period-pnl-row-${row.key}`}
                        onClick={() => activateRow(row)}
                        onKeyDown={(e) => onRowKeyDown(e, row)}
                      >
                        <td>
                          <span className="jrn-psec-period-cell">
                            <span>{row.label}</span>
                            {row.flag !== null && (
                              <Badge
                                tone={row.flag === "live" ? "accent" : "neutral"}
                                size="xs"
                                className="jrn-psec-flag"
                              >
                                {FLAG_LABEL[row.flag]}
                              </Badge>
                            )}
                            {effectiveGrain !== "day" && (
                              <span className="jrn-psec-drill-chevron" aria-hidden="true">
                                ›
                              </span>
                            )}
                          </span>
                        </td>
                        {visibleCols.map((col) => renderMetricCell(col.key, row.summary, row))}
                        <td>
                          <button
                            type="button"
                            className="jrn-psec-jump"
                            data-testid={`period-pnl-jump-${row.key}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onJumpToPeriod({ type: effectiveGrain, anchor: row.anchorDay });
                            }}
                          >
                            복기 ↗
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr data-testid="period-pnl-total">
                      <td>합계</td>
                      {visibleCols.map((col) => renderMetricCell(col.key, summary, null))}
                      <td />
                    </tr>
                    <tr className="jrn-psec-avg-row" data-testid="period-pnl-avg">
                      <td>{`행 평균 (${activeRowCount}개 기간)`}</td>
                      {visibleCols.map((col) => {
                        if (activeRowCount === 0) return <td key={col.key} />;
                        if (col.key === "n") return <td key={col.key}>{counting ? "—" : `${(summary.count / activeRowCount).toFixed(1)}건`}</td>;
                        if (col.key === "buy") return <td key={col.key}>{formatWon(summary.buyAmt / activeRowCount, false)}</td>;
                        if (col.key === "sell") return <td key={col.key}>{formatWon(summary.sellAmt / activeRowCount, false)}</td>;
                        if (col.key === "pnl") {
                          return (
                            <td key={col.key} className={totalTone ? `jrn-${totalTone}` : ""}>
                              {formatWon(summary.net / activeRowCount)}
                            </td>
                          );
                        }
                        return <td key={col.key} />;
                      })}
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="jrn-psec-cards" data-testid="period-pnl-cards">
                {rows.map((row) => {
                  const pTone = toneClass(row.summary.net);
                  const rTone = toneClass(row.summary.retPct);
                  return (
                    <button
                      key={row.key}
                      type="button"
                      className={`jrn-psec-card${row.summary.sellAmt === 0 ? " jrn-psec-empty-row" : ""}`}
                      data-testid={`period-pnl-card-${row.key}`}
                      onClick={() => activateRow(row)}
                    >
                      <span className="jrn-psec-card-label">
                        <span>{row.label}</span>
                        {row.flag !== null && (
                          <Badge tone={row.flag === "live" ? "accent" : "neutral"} size="xs">
                            {FLAG_LABEL[row.flag]}
                          </Badge>
                        )}
                      </span>
                      <span className={`jrn-psec-card-net${pTone ? ` jrn-${pTone}` : ""}`}>
                        {formatCompactWon(row.summary.net)}
                      </span>
                      <span className="jrn-psec-card-sub">
                        {`${counting ? "" : `${row.summary.count}건 · 승률 ${winText(row.summary)} · `}매수 ${formatCompactWon(row.summary.buyAmt, false)} · 매도 ${formatCompactWon(row.summary.sellAmt, false)}`}
                      </span>
                      <span className={`jrn-psec-card-ret${rTone ? ` jrn-${rTone}` : ""}`}>
                        {row.summary.buyAmt > 0 ? formatPct(row.summary.retPct) : "—"}
                      </span>
                      <DivergingBar value={row.summary.net} maxAbs={maxAbs} className="jrn-psec-cbar" />
                    </button>
                  );
                })}
                <div className="jrn-psec-card jrn-psec-card-total" data-testid="period-pnl-card-total">
                  <span className="jrn-psec-card-label">{counting ? "합계" : `합계 · ${summary.count}건`}</span>
                  <span className={`jrn-psec-card-net${totalTone ? ` jrn-${totalTone}` : ""}`}>
                    {formatCompactWon(summary.net)}
                  </span>
                  <span className="jrn-psec-card-sub">
                    {`매수 ${formatCompactWon(summary.buyAmt, false)} · 매도 ${formatCompactWon(summary.sellAmt, false)}${counting ? "" : ` · 승률 ${winText(summary)}`}`}
                  </span>
                  <span className={`jrn-psec-card-ret${totalRetTone ? ` jrn-${totalRetTone}` : ""}`}>
                    {summary.buyAmt > 0 ? formatPct(summary.retPct) : "—"}
                  </span>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
