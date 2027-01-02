import { useState } from "react";
import type { StockStoryEvent } from "../../api/generated/StockStoryEvent";
import { formatPercent, formatPrice } from "../../lib/format";
import { toneOf } from "../market-page/marketFormat";
import { PercentValue, PhoneTable, TableValue } from "../phone-ui";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { periodEnds, periodKey, type PeriodUnit, UNIT_NAMES } from "./periodEnds";
import type { PriceSince } from "./sceneModel";
import { type DayClose, datedName, sourceName, type StoryMark, type YearProfits } from "./stockPageModel";

const PRICE_WIDTH = { close: 96, rate: 80, profit: 88 } as const;
const EVENT_WIDTH = { date: 92, rate: 76 } as const;

const rateBetween = (from: number | undefined, to: number): number | null => (from === undefined ? null : (to / from - 1) * 100);

interface CloseRow {
  readonly day: DayClose;
  readonly rate: number | null;
}

interface PriceTableProps {
  readonly days: readonly DayClose[];
  readonly shown: readonly DayClose[];
  readonly unit: PeriodUnit;
  readonly profits: YearProfits | null;
}

export function PriceTable({ days, shown, unit, profits }: PriceTableProps) {
  const ends = periodEnds(shown.map(({ date }) => date), unit);
  const opening = days.findLast(({ date }) => date < shown[0]!.date);
  const rows = ends.map((index, at): CloseRow => {
    const day = shown[index]!;
    return { day, rate: rateBetween((at === 0 ? opening : shown[ends[at - 1]!])?.close, day.close) };
  }).toReversed();
  const withProfit = unit === "year" && profits !== null && profits.byYear.size > 0;
  return (
    <PhoneTable<CloseRow>
      flow
      density="compact"
      ariaLabel="기간별 주가"
      rows={rows}
      getRowKey={(row) => row.day.date}
      columns={[
        { key: "period", label: UNIT_NAMES[unit], render: ({ day }) => periodKey(day.date, unit) },
        { key: "close", label: "종가", numeric: true, width: PRICE_WIDTH.close, render: ({ day }) => formatPrice(day.close, false) },
        { key: "rate", label: "등락률", numeric: true, width: PRICE_WIDTH.rate, render: ({ rate }) => <PercentValue value={rate} /> },
        ...(withProfit ? [{
          key: "profit",
          label: "영업이익",
          numeric: true,
          width: PRICE_WIDTH.profit,
          render: ({ day }: CloseRow) => {
            const profit = profits.byYear.get(Number(day.date.slice(0, 4)));
            return <TableValue text={profit === undefined ? null : formatSignedWon(profit)} />;
          },
        }] : []),
      ]}
    />
  );
}

interface EventTableProps {
  readonly days: readonly DayClose[];
  readonly marks: readonly StoryMark[];
  readonly sourceNames: (event: StockStoryEvent) => string;
}

const headlineOf = (mark: StoryMark): string => mark.events[0]?.text ?? mark.articles[0]!.label;

export function EventTable({ days, marks, sourceNames }: EventTableProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const rows = marks.toReversed();
  if (rows.length === 0) return null;
  const dayOf = (mark: StoryMark) => days[mark.index]!;
  const told = rows.find((mark) => dayOf(mark).date === chosen) ?? rows.find((mark) => mark.lit) ?? rows[0]!;
  return (
    <div className="stock-events">
      <PhoneTable<StoryMark>
        flow
        density="compact"
        ariaLabel="그날 있었던 일"
        rows={rows}
        getRowKey={(mark) => dayOf(mark).date}
        activeRowKey={dayOf(told).date}
        onRowClick={(mark) => setChosen(dayOf(mark).date)}
        rowData={(mark) => ({
          "data-testid": mark.events[0] === undefined ? "stock-article-mark" : "stock-event",
          "data-direction": mark.events[0]?.direction ?? "article",
          "data-lit": String(mark.lit),
        })}
        columns={[
          { key: "date", label: "날짜", width: EVENT_WIDTH.date, render: (mark) => dayOf(mark).date.slice(2).replaceAll("-", ".") },
          { key: "text", label: "있었던 일", align: "left", render: headlineOf },
          {
            key: "rate",
            label: "등락률",
            numeric: true,
            width: EVENT_WIDTH.rate,
            render: (mark) => <PercentValue value={rateBetween(days[mark.index - 1]?.close, dayOf(mark).close)} />,
          },
        ]}
      />
      <div className="stock-event-told" data-testid="stock-event-told">
        <p className="stock-note">{datedName(dayOf(told).date)}, 종가 {formatPrice(dayOf(told).close, false)}원</p>
        {told.events.map((event) => (
          <div key={event.text}>
            <p>{event.text}</p>
            <p className="stock-note">{sourceNames(event)}</p>
          </div>
        ))}
        {told.articles.map((article) => (
          <div key={article.id}>
            <p>{article.label}</p>
            <p className="stock-note">{sourceName(article)}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

interface SinceRow {
  readonly day: DayClose;
  readonly rate: number | null;
}

export function SinceTable({ since: { days, rate, note } }: { readonly since: PriceSince }) {
  const rows: readonly SinceRow[] = [{ day: days.at(-1)!, rate }, { day: days[0]!, rate: null }];
  return (
    <div className="stock-quarters">
      <h3 className="page-part-title">주가</h3>
      <p className="stock-note">{note}</p>
      <PhoneTable<SinceRow>
        flow
        density="compact"
        ariaLabel={`주가, ${note}`}
        rows={rows}
        getRowKey={(row) => row.day.date}
        columns={[
          { key: "date", label: "날짜", render: ({ day }) => day.date.slice(2).replaceAll("-", ".") },
          { key: "close", label: "종가", numeric: true, width: PRICE_WIDTH.close, render: ({ day }) => formatPrice(day.close, false) },
          { key: "rate", label: "그 뒤", numeric: true, width: PRICE_WIDTH.rate, render: (row) => (row.rate === null ? null : <TableValue text={formatPercent(row.rate)} direction={toneOf(row.rate)} />) },
        ]}
      />
    </div>
  );
}
