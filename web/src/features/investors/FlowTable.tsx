import { type CSSProperties, memo, type PointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import type { KstDate } from "../../api/generated/KstDate";
import { formatPercent } from "../../lib/format";
import type { WindowedRows } from "../market-window/useWindowedRows";
import { ColHead } from "../ui/ColHead";
import { formatCloseWon, formatDayShort, formatNet, formatTraded, valueTone } from "./columns";
import { amountOpacity, type DaySpan, type FlowLine, type FlowRange, inSpan, priceChangePct, type SidesByDay, type SingleParty, STREAK_MIN_DAYS, strongAmount, totalOf, tradedWithin } from "./flow";
import type { FlowTableColumns } from "./tableColumns";

interface Props {
  readonly rows: readonly InvestorDay[];
  readonly periodRows: readonly InvestorDay[];
  readonly estimatedDays: ReadonlySet<KstDate>;
  readonly lines: readonly FlowLine[];
  readonly single: SingleParty | null;
  readonly sides: SidesByDay;
  readonly unit: InvestorViewUnit;
  readonly columns: FlowTableColumns;
  readonly summary: FlowRange | null;
  readonly streaks: ReadonlyMap<string, number>;
  readonly windowed: WindowedRows;
  readonly aimed: KstDate | null;
  readonly selected: DaySpan | null;
  readonly footer: ReactNode;
  readonly onScroll: () => void;
  readonly onAim: ((day: KstDate | null) => void) | null;
  readonly onPick: (span: { readonly anchor: KstDate; readonly day: KstDate } | null) => void;
}

const SummaryRow = memo(function SummaryRow({ range, lines, single, sides, unit, columns, streaks }: Pick<Props, "lines" | "single" | "sides" | "unit" | "columns" | "streaks"> & { readonly range: FlowRange }) {
  const change = priceChangePct(range);
  const traded = single === null ? null : tradedWithin(range.rows, sides, single);
  const partly = traded !== null && traded.days < range.rows.length ? `기록이 있는 ${traded.days}일의 합계` : undefined;
  return (
    <div className="inv-tr inv-sum" role="row" data-testid="investors-summary" data-days={range.rows.length}>
      <span role="cell" className="inv-cell inv-cell-day"><b>{range.rows.length}일</b><small>합계</small></span>
      {columns.close && <span role="cell" className="inv-cell" />}
      {columns.rate && (
        <span role="cell" className="inv-cell" data-col="changeRateBp" data-tone={valueTone(change ?? 0)}><b>{change === null ? "—" : formatPercent(change)}</b></span>
      )}
      {single !== null && (
        <>
          <span role="cell" className="inv-cell" data-col="bought" title={partly}><b>{traded === null ? "—" : formatTraded(traded.boughtWon, traded.boughtShares, unit, columns.amountPx)}</b></span>
          <span role="cell" className="inv-cell" data-col="sold" title={partly}><b>{traded === null ? "—" : formatTraded(traded.soldWon, traded.soldShares, unit, columns.amountPx)}</b></span>
        </>
      )}
      {lines.map((line) => {
        const total = totalOf(range.rows, line);
        const streak = streaks.get(line.key) ?? 0;
        return (
          <span key={line.key} role="cell" className="inv-cell" data-col={line.key} data-tone={valueTone(total)}>
            <b>{formatNet(total, unit, columns.amountPx)}</b>
            {streak >= STREAK_MIN_DAYS && <small data-testid={`investors-streak-${line.key}`}>{streak}일째</small>}
          </span>
        );
      })}
    </div>
  );
});

const DayRow = memo(function DayRow({ row, estimated, lines, single, bought, sold, unit, columns, strong, aimed, picked }: Pick<Props, "lines" | "single" | "unit" | "columns"> & {
  readonly row: InvestorDay;
  readonly estimated: boolean;
  readonly bought: string | null;
  readonly sold: string | null;
  readonly strong: number;
  readonly aimed: boolean;
  readonly picked: "in" | "out" | undefined;
}) {
  return (
    <div className="inv-tr inv-row" role="row" data-testid="investors-row" data-day={row.day} data-estimated={estimated ? "true" : undefined} data-aimed={aimed ? "" : undefined} data-picked={picked}>
      <span role="cell" data-col="day" className="inv-cell inv-cell-day" title={estimated ? `${row.day} (장중 잠정)` : row.day}>{formatDayShort(row.day)}</span>
      {columns.close && <span role="cell" data-col="closeWon" className="inv-cell">{formatCloseWon(row.closeWon)}</span>}
      {columns.rate && <span role="cell" data-col="changeRateBp" className="inv-cell" data-tone={valueTone(row.changeRateBp)}>{row.closeWon > 0 ? formatPercent(row.changeRateBp / 100) : "—"}</span>}
      {single !== null && (
        <>
          <span role="cell" data-col="bought" className="inv-cell inv-side">{bought ?? "—"}</span>
          <span role="cell" data-col="sold" className="inv-cell inv-side">{sold ?? "—"}</span>
        </>
      )}
      {lines.map((line) => {
        const value = line.of(row);
        return (
          <span key={line.key} role="cell" data-col={line.key} className="inv-cell inv-amount" data-tone={valueTone(value)} style={{ "--inv-strength": amountOpacity(value, strong) } as CSSProperties}>
            {formatNet(value, unit, columns.amountPx)}
          </span>
        );
      })}
    </div>
  );
});

const rowDayAt = (target: EventTarget): KstDate | null => (target as Element).closest<HTMLElement>("[data-day]")?.dataset.day ?? null;

export function FlowTable({ rows, periodRows, estimatedDays, lines, single, sides, unit, columns, summary, streaks, windowed, aimed, selected, footer, onScroll, onAim, onPick }: Props) {
  const anchor = useRef<KstDate | null>(null);
  const moved = useRef(false);
  const strong = useMemo(() => strongAmount(periodRows, lines), [periodRows, lines]);
  const { start, end } = windowed.range;

  useEffect(() => {
    const release = () => {
      anchor.current = null;
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, []);

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerType === "touch") return;
    anchor.current = rowDayAt(event.target);
    moved.current = false;
  };
  const onPointerMove = (event: PointerEvent) => {
    const day = rowDayAt(event.target);
    if (anchor.current === null) {
      if (event.pointerType !== "touch") onAim?.(day);
      return;
    }
    if (day === null || (day === anchor.current && !moved.current)) return;
    moved.current = true;
    onPick({ anchor: anchor.current, day });
  };
  const onClick = useCallback(() => {
    if (!moved.current) onPick(null);
    moved.current = false;
  }, [onPick]);

  const style = { "--inv-cols": columns.template, "--inv-row-h": `${windowed.rowHeight}px` } as CSSProperties;
  return (
    <div className="inv-table" role="table" aria-label="일별 투자자" data-testid="investors-table" data-col-count={columns.count} style={style}>
      <div ref={windowed.scroller} className="inv-body" data-testid="investors-scroller" onScroll={onScroll}>
        <div className="inv-top">
          <ColHead className="inv-tr inv-th" role="row">
            <span role="columnheader" className="inv-cell inv-cell-day" data-col="day">일자</span>
            {columns.close && <span role="columnheader" className="inv-cell" data-col="closeWon">종가</span>}
            {columns.rate && <span role="columnheader" className="inv-cell" data-col="changeRateBp">등락률</span>}
            {single !== null && (
              <>
                <span role="columnheader" className="inv-cell" data-col="bought">{unit === "shares" ? "산 수량" : "산 금액"}</span>
                <span role="columnheader" className="inv-cell" data-col="sold">{unit === "shares" ? "판 수량" : "판 금액"}</span>
              </>
            )}
            {lines.map((line) => <span key={line.key} role="columnheader" className="inv-cell" data-col={line.key}>{single === null ? line.label : "순매수"}</span>)}
          </ColHead>
          {summary !== null && <SummaryRow range={summary} lines={lines} single={single} sides={sides} unit={unit} columns={columns} streaks={streaks} />}
        </div>
        <div ref={windowed.list} className="inv-list" style={windowed.spacing} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerLeave={() => onAim?.(null)} onClick={onClick}>
          {rows.slice(start, end).map((row) => {
            const day = single === null ? null : sides.get(row.day)?.[single];
            return (
              <DayRow
                key={row.day}
                row={row}
                estimated={estimatedDays.has(row.day)}
                lines={lines}
                single={single}
                bought={day == null ? null : formatTraded(day.boughtWon, day.boughtShares, unit, columns.amountPx)}
                sold={day == null ? null : formatTraded(day.soldWon, day.soldShares, unit, columns.amountPx)}
                unit={unit}
                columns={columns}
                strong={strong}
                aimed={aimed === row.day}
                picked={selected === null ? undefined : inSpan(row.day, selected) ? "in" : "out"}
              />
            );
          })}
        </div>
        {footer}
      </div>
    </div>
  );
}
