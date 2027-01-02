import { useEffect, useMemo, useState } from "react";
import { PhoneTable, type PhoneTableColumn } from "../phone-ui/PhoneTable";
import { Segmented } from "../ui/Segmented";
import { EmptyState, ErrorState } from "../overlay/State";
import {
  DOW_KO,
  dayShortLabel,
  formatCompactWon,
  formatMinutes,
  formatPct,
  formatWon,
  matchTradeFilter,
  toneClass,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import { matchesTerms, parsePatternFilter, PATTERN_CONDITIONS, patternFilterKey } from "./journalPatternConditions";
import { conditionTable, summarizePatterns, type JournalPatternData } from "./journalPatternModel";
import { useJournalStore } from "./journalStore";
import type { JournalSort, JournalTrade } from "./journalTypes";
import { formatWhereWon, formatWinRate } from "./journalWhereModel";
import { salePnl, saleRetPct, type OpenSale, type SaleStatus } from "./realizedTrades";

export function toneCssClass(value: number): string {
  const tone = toneClass(value);
  if (tone === "up") return "phone-jrn-tone-up";
  if (tone === "dn") return "phone-jrn-tone-dn";
  return "phone-jrn-tone-flat";
}

const SALE_SHORT_STATUS: Record<SaleStatus, string> = {
  receiving: "받는 중",
  failed: "받지 못함",
  unasked: "받기 전",
  unavailable: "체결 없음",
  unmatched: "산 기록 없음",
};

function weekdayOf(day: string): string {
  return DOW_KO[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? "";
}

export interface DayPnl {
  readonly day: string;
  readonly pnl: number;
}

export function PhoneJournalDays({
  days,
  selected,
  onSelect,
}: {
  readonly days: readonly DayPnl[];
  readonly selected: string | null;
  readonly onSelect: (day: string) => void;
}) {
  const spansMonths = days.length > 1 && days[0]!.day.slice(0, 7) !== days[days.length - 1]!.day.slice(0, 7);
  return (
    <div className="phone-jrn-days" role="group" aria-label="일별 손익" data-testid="phone-journal-days">
      {days.map(({ day, pnl }) => {
        const dayOfMonth = Number(day.slice(8, 10));
        return (
          <button
            key={day}
            type="button"
            className="phone-jrn-day"
            data-journal-day={day}
            aria-pressed={selected === day}
            aria-label={`${Number(day.slice(5, 7))}월 ${dayOfMonth}일 ${formatWon(pnl)}원`}
            onClick={() => onSelect(day)}
          >
            <span className="phone-jrn-day-date">
              {`${weekdayOf(day)} ${spansMonths ? `${Number(day.slice(5, 7))}/` : ""}${dayOfMonth}`}
            </span>
            <span className={toneCssClass(pnl)}>{formatCompactWon(pnl)}</span>
          </button>
        );
      })}
    </div>
  );
}

export type PhoneJournalRow =
  | { readonly kind: "held-group"; readonly count: number; readonly pnl: number }
  | { readonly kind: "closed-group" }
  | { readonly kind: "held"; readonly trade: JournalTrade }
  | { readonly kind: "trade"; readonly trade: JournalTrade; readonly pnl: number; readonly ret: number }
  | { readonly kind: "sale"; readonly sale: OpenSale };

const TRADE_SORT_KEYS: readonly JournalSort[] = ["time", "ret", "pnl"];

const isSortKey = (key: string): key is JournalSort => TRADE_SORT_KEYS.some((sortKey) => sortKey === key);

export function PhoneJournalTradeTable({
  rows,
  dated,
  saleStatusOf,
  onOpenTrade,
  onOpenSale,
}: {
  readonly rows: readonly PhoneJournalRow[];
  readonly dated: boolean;
  readonly saleStatusOf: (sale: OpenSale) => SaleStatus;
  readonly onOpenTrade: (tradeId: string) => void;
  readonly onOpenSale: (key: string) => void;
}) {
  const afterCost = useJournalStore((s) => s.afterCost);
  const sort = useJournalStore((s) => s.sort);
  const sortDir = useJournalStore((s) => s.sortDir);
  const setSort = useJournalStore((s) => s.setSort);

  const figures = (row: PhoneJournalRow): { readonly pnl: number; readonly ret: number } | null => {
    if (row.kind === "held") return { pnl: tradePnl(row.trade, afterCost), ret: tradeRetPct(row.trade, afterCost) };
    if (row.kind === "trade") return { pnl: row.pnl, ret: row.ret };
    if (row.kind === "sale") return { pnl: salePnl(row.sale, afterCost), ret: saleRetPct(row.sale, afterCost) };
    return null;
  };

  const whenOf = (row: PhoneJournalRow): string => {
    if (row.kind === "sale") return dated ? dayShortLabel(row.sale.day) : SALE_SHORT_STATUS[saleStatusOf(row.sale)];
    if (row.kind !== "trade" && row.kind !== "held") return "";
    const { trade } = row;
    if (dated || trade.entryDay !== trade.exitDay) return dayShortLabel(trade.entryDay);
    return formatMinutes(trade.entryMin);
  };

  const columns: readonly [PhoneTableColumn<PhoneJournalRow>, ...PhoneTableColumn<PhoneJournalRow>[]] = [
    {
      key: "name",
      label: "종목",
      render: (row) => {
        if (row.kind === "held-group") {
          return (
            <span className="phone-jrn-group">
              <span data-testid="phone-journal-held-heading">{`보유 중 ${row.count}건`}</span>
              <span>
                {"평가손익 "}
                <span className={toneCssClass(row.pnl)}>{`${formatWon(row.pnl)}원`}</span>
              </span>
            </span>
          );
        }
        if (row.kind === "closed-group") return "판 거래";
        const name = row.kind === "sale" ? row.sale.name : row.trade.name;
        return (
          <span className="phone-jrn-name">
            {name}
            {row.kind === "sale" && dated && <small>{SALE_SHORT_STATUS[saleStatusOf(row.sale)]}</small>}
          </span>
        );
      },
    },
    {
      key: "time",
      label: dated ? "산 날" : "산 시각",
      sortable: true,
      width: 64,
      render: (row) => <span className="phone-jrn-when">{whenOf(row)}</span>,
    },
    {
      key: "ret",
      label: "수익률",
      sortable: true,
      width: 72,
      numeric: true,
      render: (row) => {
        const value = figures(row);
        return value && <span className={toneCssClass(value.pnl)}>{formatPct(value.ret)}</span>;
      },
    },
    {
      key: "pnl",
      label: "손익 원",
      sortable: true,
      width: 96,
      numeric: true,
      render: (row) => {
        const value = figures(row);
        return value && <span className={toneCssClass(value.pnl)}>{formatWon(value.pnl)}</span>;
      },
    },
  ];

  return (
    <PhoneTable
      flow
      density="compact"
      className="phone-jrn-table"
      ariaLabel="거래"
      columns={columns}
      rows={rows}
      getRowKey={(row) => {
        if (row.kind === "held-group" || row.kind === "closed-group") return row.kind;
        return row.kind === "sale" ? `sale:${row.sale.key}` : row.trade.id;
      }}
      rowKind={(row) => (row.kind === "held-group" || row.kind === "closed-group" ? "group" : undefined)}
      rowData={(row): Readonly<Record<`data-${string}`, string>> => {
        if (row.kind === "sale") return { "data-testid": "phone-journal-sale-row" };
        if (row.kind === "held") return { "data-testid": "phone-journal-held-row", "data-trade-id": row.trade.id };
        if (row.kind === "trade") return { "data-testid": "phone-journal-trade-row", "data-trade-id": row.trade.id };
        return {};
      }}
      sort={{ key: sort, direction: sortDir === -1 ? "desc" : "asc" }}
      onSortChange={(next) => {
        if (isSortKey(next.key)) setSort(next.key);
      }}
      onRowClick={(row) => {
        if (row.kind === "sale") onOpenSale(row.sale.key);
        else if (row.kind === "held" || row.kind === "trade") onOpenTrade(row.trade.id);
      }}
    />
  );
}

export type PhoneJournalAxis = "slot" | "style" | "day" | "pattern";

const AXIS_OPTIONS: readonly { readonly value: PhoneJournalAxis; readonly label: string; readonly head: string }[] = [
  { value: "slot", label: "시간대", head: "시간대" },
  { value: "style", label: "진입", head: "진입" },
  { value: "day", label: "날짜", head: "날짜" },
  { value: "pattern", label: "패턴", head: "패턴" },
];

export interface PhoneJournalGroup {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly wins: number;
  readonly pnl: number;
}

const TOTAL_KEY = "total";

function withTotal(groups: readonly PhoneJournalGroup[]): readonly PhoneJournalGroup[] {
  if (groups.length === 0) return groups;
  const total = groups.reduce(
    (sum, group) => ({ ...sum, count: sum.count + group.count, wins: sum.wins + group.wins, pnl: sum.pnl + group.pnl }),
    { key: TOTAL_KEY, label: "합계", count: 0, wins: 0, pnl: 0 },
  );
  return [...groups, total];
}

export function PhoneJournalAxisTable({
  slots,
  styles,
  days,
  periodTrades,
  pattern,
  onPickDay,
}: {
  readonly slots: readonly PhoneJournalGroup[];
  readonly styles: readonly PhoneJournalGroup[];
  readonly days: readonly PhoneJournalGroup[];
  readonly periodTrades: readonly JournalTrade[];
  readonly pattern: JournalPatternData;
  readonly onPickDay: (day: string) => void;
}) {
  const [axis, setAxis] = useState<PhoneJournalAxis>("slot");
  const filters = useJournalStore((s) => s.filters);
  const afterCost = useJournalStore((s) => s.afterCost);
  const storedNotes = useJournalStore((s) => s.notes);
  const toggleFilter = useJournalStore((s) => s.toggleFilter);
  const requestPatterns = useJournalStore((s) => s.requestPatterns);

  useEffect(() => {
    if (axis === "pattern") requestPatterns();
  }, [axis, requestPatterns]);

  const patterns = useMemo<readonly PhoneJournalGroup[]>(() => {
    if (axis !== "pattern") return [];
    const base = periodTrades.filter((trade) => matchTradeFilter(trade, filters, storedNotes, afterCost, pattern.index, "pattern"));
    const active = filters.pattern === null ? null : parsePatternFilter(filters.pattern);
    const narrowed = active === null ? base : base.filter((trade) => matchesTerms(trade.id, active, pattern.index));
    const summary = summarizePatterns(PATTERN_CONDITIONS.map((condition) => conditionTable(condition, narrowed, pattern.index, afterCost)));
    return [...summary.best, ...summary.worst].map((row) => ({
      key: patternFilterKey(row.condition.id, row.bin),
      label: `${row.condition.name} ${row.bin}`,
      count: row.agg.n,
      wins: row.agg.w,
      pnl: row.agg.net,
    }));
  }, [axis, periodTrades, filters, storedNotes, afterCost, pattern.index]);

  const rows = axis === "slot" ? withTotal(slots) : axis === "style" ? withTotal(styles) : axis === "day" ? days : patterns;
  const activeKey =
    axis === "slot" && filters.slot !== null
      ? String(filters.slot)
      : axis === "style" && filters.style !== null
        ? String(filters.style)
        : axis === "pattern"
          ? filters.pattern
          : null;
  const head = AXIS_OPTIONS.find((option) => option.value === axis)!.head;

  const columns: readonly [PhoneTableColumn<PhoneJournalGroup>, ...PhoneTableColumn<PhoneJournalGroup>[]] = [
    { key: "name", label: head, render: (row) => row.label },
    { key: "count", label: "건수", width: 52, numeric: true, render: (row) => <span className="phone-jrn-count">{row.count}</span> },
    { key: "win", label: "승률", width: 64, numeric: true, render: (row) => formatWinRate((row.wins / row.count) * 100) },
    {
      key: "pnl",
      label: "손익",
      width: 88,
      numeric: true,
      render: (row) => <span className={toneCssClass(row.pnl)}>{formatWhereWon(row.pnl)}</span>,
    },
  ];

  const body = () => {
    if (axis === "pattern" && pattern.status === "loading") return <EmptyState kind="waiting" title="진입 자리를 계산하는 중입니다" />;
    if (axis === "pattern" && pattern.status === "error") return <ErrorState message="진입 자리를 불러오지 못했습니다" retry={pattern.retry} />;
    if (axis === "pattern" && pattern.status === "demo") return <EmptyState kind="none" title="데모 매매에는 진입 자리 자료가 없습니다" />;
    return (
      <PhoneTable
        flow
        density="compact"
        className="phone-jrn-table"
        ariaLabel={`${head}별 손익`}
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.key}
        rowKind={(row) => (row.key === TOTAL_KEY ? "total" : undefined)}
        activeRowKey={activeKey}
        emptyTitle={axis === "pattern" ? "표본이 모자랍니다" : "거래가 없습니다"}
        onRowClick={(row) => {
          if (row.key === TOTAL_KEY) return;
          if (axis === "day") onPickDay(row.key);
          else if (axis === "pattern") toggleFilter("pattern", row.key);
          else toggleFilter(axis, Number(row.key));
        }}
      />
    );
  };

  return (
    <section className="phone-jrn-axis" data-testid="phone-journal-axis">
      <Segmented
        label="분석 기준"
        className="phone-jrn-seg"
        options={AXIS_OPTIONS}
        value={axis}
        onChange={(next) => setAxis(next as PhoneJournalAxis)}
      />
      {body()}
    </section>
  );
}
