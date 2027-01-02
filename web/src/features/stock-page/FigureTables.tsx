import { useState } from "react";
import { formatPrice } from "../../lib/format";
import { MissingValue, PhoneTable, type PhoneTableColumn, TableValue } from "../phone-ui";
import type { PhoneTableSort } from "../phone-ui/types";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { BASE_NAMES, type CompanyBook, type FigureKey, formatBase, formatFigure, formatTimes, PAIRS, pairedValues, periodLabel, type PeriodValue, ROW_NAMES, type Span, type ValuationDay, type ValuationKey } from "./figuresModel";
import { type InventoryQuarter, inventoryTotal, shownParts } from "./inventoryModel";
import { periodEnds, periodKey, UNIT_NAMES } from "./periodEnds";
import type { PriceRangeId } from "./stockPageModel";
import type { PeerTimes } from "./ValuationPlot";

const SHOWN_PERIODS = 8;
const VALUE_WIDTH = 92;
const PART_WIDTH = 76;
const VALUATION_WIDTH = { price: 84, base: 92, times: 72 } as const;
const PEER_WIDTH = 96;

interface FigureRowData extends PeriodValue {
  readonly other: number | null;
  readonly before: number | null;
}

export function FigureTable({ book, span, figure }: { readonly book: CompanyBook; readonly span: Span; readonly figure: FigureKey }) {
  const pair = PAIRS[figure];
  const series: readonly PeriodValue[] = book[span][figure];
  const found = pair === undefined ? series.map((point) => ({ ...point, other: null })) : pairedValues(book[span], pair);
  const rows = found.slice(-SHOWN_PERIODS).toReversed().map((point): FigureRowData => ({
    ...point,
    before: series.find(({ year, quarter }) => year === point.year - 1 && quarter === point.quarter)?.value ?? null,
  }));
  const value = (key: string, label: string, read: (row: FigureRowData) => number | null): PhoneTableColumn<FigureRowData> => ({
    key,
    label,
    numeric: true,
    width: VALUE_WIDTH,
    render: (row) => {
      const found = read(row);
      return found === null ? <MissingValue /> : formatFigure(figure, found);
    },
  });
  const values = pair === undefined
    ? [value("value", ROW_NAMES[figure], (row) => row.value), value("before", "1년 전", (row) => row.before)]
    : pair.kind === "beside"
      ? [value("other", pair.names[0], (row) => row.other), value("value", pair.names[1], (row) => row.value)]
      : [value("other", pair.names[0], (row) => row.other), value("value", pair.names[1], (row) => row.value), value("total", "합계", (row) => row.value + (row.other ?? 0))];
  return (
    <PhoneTable<FigureRowData>
      flow
      density="compact"
      ariaLabel={`${ROW_NAMES[figure]} 표`}
      rows={rows}
      getRowKey={(row) => periodLabel(row)}
      columns={[{ key: "period", label: span === "years" ? "연도" : "분기", render: (row) => periodLabel(row) }, ...values]}
    />
  );
}

interface PartRow {
  readonly key: string;
  readonly name: string;
  readonly read: (quarter: InventoryQuarter) => number;
}

export function InventoryTable({ quarters, label }: { readonly quarters: readonly InventoryQuarter[]; readonly label: string }) {
  const last = quarters.at(-1);
  if (last === undefined) return null;
  const yearAgo = quarters.find(({ year, quarter }) => year === last.year - 1 && quarter === last.quarter);
  const columns = [...new Set([yearAgo, quarters.at(-2), last])].filter((quarter) => quarter !== undefined);
  const parts: readonly PartRow[] = [
    ...shownParts(columns).map(({ key, name }): PartRow => ({ key, name, read: ({ parts: held }) => held[key] })),
    { key: "total", name: "합계", read: ({ parts: held }) => inventoryTotal(held) },
  ];
  return (
    <PhoneTable<PartRow>
      flow
      density="compact"
      ariaLabel={`${label} 재고 표`}
      rows={parts}
      getRowKey={(row) => row.key}
      rowKind={(row) => (row.key === "total" ? "total" : undefined)}
      columns={[
        { key: "part", label: "항목", render: (row) => row.name },
        ...columns.map((quarter): PhoneTableColumn<PartRow> => ({
          key: periodLabel(quarter),
          label: periodLabel(quarter),
          numeric: true,
          width: PART_WIDTH,
          render: (row) => formatSignedWon(row.read(quarter)),
        })),
      ]}
    />
  );
}

const valuationUnit = (range: PriceRangeId) => (range === "5y" ? "year" : range === "3y" ? "quarter" : "month");

export function ValuationTable({ valuation, days, range }: { readonly valuation: ValuationKey; readonly days: readonly ValuationDay[]; readonly range: PriceRangeId }) {
  const unit = valuationUnit(range);
  const rows = periodEnds(days.map(({ date }) => date), unit).map((index) => days[index]!).toReversed();
  const none = valuation === "per" ? "적자" : "자본 잠식";
  return (
    <PhoneTable<ValuationDay>
      flow
      density="compact"
      ariaLabel={`주가와 ${ROW_NAMES[valuation]} 표`}
      rows={rows}
      getRowKey={(row) => row.date}
      columns={[
        { key: "period", label: UNIT_NAMES[unit], render: (row) => periodKey(row.date, unit) },
        { key: "price", label: "주가", numeric: true, width: VALUATION_WIDTH.price, render: (row) => formatPrice(row.close, false) },
        { key: "base", label: BASE_NAMES[valuation].name, numeric: true, width: VALUATION_WIDTH.base, render: (row) => (row.base === null ? <MissingValue /> : formatBase(row.base)) },
        { key: "times", label: ROW_NAMES[valuation], numeric: true, width: VALUATION_WIDTH.times, render: (row) => (row.base === null ? <MissingValue /> : <TableValue text={row.times === null ? none : formatTimes(row.times)} />) },
      ]}
    />
  );
}

export function PeerTimesTable({ valuation, peers }: { readonly valuation: ValuationKey; readonly peers: readonly PeerTimes[] }) {
  const [sort, setSort] = useState<PhoneTableSort<"times">>({ key: "times", direction: "desc" });
  const rows = peers.toSorted((a, b) => (sort.direction === "desc" ? b.times - a.times : a.times - b.times));
  return (
    <PhoneTable<PeerTimes, "name" | "times">
      flow
      density="compact"
      ariaLabel={`테마 종목 ${ROW_NAMES[valuation]} 표`}
      rows={rows}
      getRowKey={(row) => row.name}
      activeRowKey={peers.find(({ isSelf }) => isSelf)?.name ?? null}
      sort={sort}
      onSortChange={(next) => setSort({ key: "times", direction: next.direction })}
      columns={[
        { key: "name", label: "종목", render: (row) => row.name },
        { key: "times", label: ROW_NAMES[valuation], numeric: true, sortable: true, width: PEER_WIDTH, render: (row) => formatTimes(row.times) },
      ]}
    />
  );
}
