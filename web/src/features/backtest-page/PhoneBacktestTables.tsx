import { useMemo, useState } from "react";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { PhoneTable, type PhoneTableColumn } from "../phone-ui/PhoneTable";
import { direction } from "./compare";
import { monthKey } from "./curves";
import { DEFAULT_VIEW, reasonText, sortedBy, tradeKey, viewTrades, type SortKey, type TradeView } from "./trades";
import { SIGNAL_TONE_LABEL, type SignalTone, type VerdictSignal } from "./verdict";
import type { WindowReturn } from "./workbench";

const MONTHS_SHOWN = 8;

const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}`;

export const formatChange = (value: number | null) => (value === null || !Number.isFinite(value) ? "—" : `${signed(value * 100)}%`);

function Tone({ value, text }: { readonly value: number | null; readonly text?: string }) {
  if (value === null) return <span className="phone-bt-faint">—</span>;
  return (
    <span className="phone-bt-tone" data-dir={direction(value)}>
      {text ?? formatChange(value)}
    </span>
  );
}

interface MonthRow {
  readonly month: string;
  readonly strategy: number;
  readonly bench: number | null;
}

function benchMonths(result: BacktestResult): ReadonlyMap<string, number> {
  const points = result.benchmark?.equity ?? [];
  const closes = new Map<string, number>();
  for (const point of points) closes.set(point.date.slice(0, 7), point.equity);
  const returns = new Map<string, number>();
  let previous = points[0]?.equity;
  for (const [month, close] of closes) {
    if (previous) returns.set(month, close / previous - 1);
    previous = close;
  }
  return returns;
}

export function PhoneBacktestMonths({ result }: { readonly result: BacktestResult }) {
  const [all, setAll] = useState(false);
  const rows = useMemo<readonly MonthRow[]>(() => {
    const bench = benchMonths(result);
    return result.monthly
      .map(({ year, month, value }) => {
        const key = monthKey(year, month);
        return { month: key, strategy: value, bench: bench.get(key) ?? null };
      })
      .sort((a, b) => b.month.localeCompare(a.month));
  }, [result]);
  if (rows.length === 0) return null;
  const benchName = result.benchmark?.name;
  const columns: readonly [PhoneTableColumn<MonthRow>, ...PhoneTableColumn<MonthRow>[]] = [
    { key: "month", label: "월", render: (row) => row.month.replace("-", ".") },
    { key: "strategy", label: "전략", width: 82, numeric: true, render: (row) => <Tone value={row.strategy} /> },
    ...(benchName
      ? [
          { key: "bench", label: benchName, width: 82, numeric: true, render: (row: MonthRow) => <Tone value={row.bench} /> },
          {
            key: "gap",
            label: "차이 %p",
            width: 82,
            numeric: true,
            render: (row: MonthRow) => {
              const gap = row.bench === null ? null : row.strategy - row.bench;
              return <Tone value={gap} text={gap === null ? undefined : signed(gap * 100)} />;
            },
          },
        ]
      : []),
  ];
  return (
    <section className="phone-bt-table-sec" aria-label="월별 수익률" data-testid="phone-bt-months">
      <div className="phone-bt-sec-top">
        <h2 className="phone-bt-sec-title">월별 수익률</h2>
        {!all && rows.length > MONTHS_SHOWN && <span className="phone-bt-caption">{`최근 ${MONTHS_SHOWN}개월`}</span>}
        {rows.length > MONTHS_SHOWN && (
          <button type="button" className="phone-bt-opt-btn" aria-pressed={all} onClick={() => setAll((prev) => !prev)}>
            {all ? "접기" : `전체 ${rows.length}개월`}
          </button>
        )}
      </div>
      <PhoneTable
        flow
        density="compact"
        ariaLabel="월별 수익률"
        columns={columns}
        rows={all ? rows : rows.slice(0, MONTHS_SHOWN)}
        getRowKey={(row) => row.month}
      />
    </section>
  );
}

export function PhoneBacktestChecks({
  signals,
  onOpen,
}: {
  readonly signals: readonly VerdictSignal[];
  readonly onOpen: (key: string) => void;
}) {
  const resultLabel = (tone: SignalTone) => (tone === "ok" ? "통과" : SIGNAL_TONE_LABEL[tone]);
  const columns: readonly [PhoneTableColumn<VerdictSignal>, ...PhoneTableColumn<VerdictSignal>[]] = [
    { key: "title", label: "항목", render: (signal) => signal.title },
    { key: "value", label: "값", width: 128, numeric: true, render: (signal) => signal.value },
    {
      key: "result",
      label: "결과",
      width: 68,
      render: (signal) => (
        <span className="phone-bt-result" data-tone={signal.tone}>
          {resultLabel(signal.tone)}
        </span>
      ),
    },
  ];
  return (
    <section className="phone-bt-table-sec" aria-label="검증" data-testid="phone-bt-checks">
      <div className="phone-bt-sec-top">
        <h2 className="phone-bt-sec-title">검증</h2>
        <span className="phone-bt-caption" data-testid="phone-bt-verdict">
          {`${signals.length}개 중 ${signals.filter((signal) => signal.tone === "ok").length}개 통과`}
        </span>
      </div>
      <PhoneTable
        flow
        density="compact"
        ariaLabel="검증"
        columns={columns}
        rows={signals}
        getRowKey={(signal) => signal.key}
        rowData={(signal) => ({ "data-signal": signal.key })}
        onRowClick={(signal) => onOpen(signal.key)}
      />
    </section>
  );
}

const TRADE_SORTS: readonly SortKey[] = ["name", "entry", "reason", "return"];

const isTradeSort = (key: string): key is SortKey => TRADE_SORTS.some((sort) => sort === key);

export function PhoneBacktestTrades({
  result,
  onOpen,
}: {
  readonly result: BacktestResult;
  readonly onOpen: (index: number) => void;
}) {
  const [view, setView] = useState<TradeView>(DEFAULT_VIEW);
  const rows = useMemo(() => viewTrades(result.trades, null, view), [result.trades, view]);
  const lastYear = result.lastDay?.slice(0, 4);
  const day = (date: string) => (date.slice(0, 4) === lastYear ? date.slice(5) : date.slice(2)).replaceAll("-", ".");
  const columns: readonly [PhoneTableColumn<BacktestTrade, SortKey>, ...PhoneTableColumn<BacktestTrade, SortKey>[]] = [
    { key: "name", label: "종목", sortable: true, defaultSort: "asc", render: (trade) => trade.name || trade.code },
    {
      key: "entry",
      label: "산 날",
      sortable: true,
      width: 68,
      render: (trade) => <span className="phone-bt-faint">{day(trade.entryDate)}</span>,
    },
    {
      key: "reason",
      label: "나온 까닭",
      sortable: true,
      defaultSort: "asc",
      width: 92,
      render: (trade) => <span className="phone-bt-faint">{trade.exitDate ? reasonText(trade) : "보유 중"}</span>,
    },
    { key: "return", label: "수익률", sortable: true, width: 76, numeric: true, render: (trade) => {
        const value = trade.returnPct;
        return <Tone value={value === null ? null : value / 100} text={value === null ? undefined : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}%`} />;
      } },
  ];
  return (
    <div className="phone-bt-trades" data-testid="phone-bt-trade-list">
      <PhoneTable
        flow
        density="compact"
        ariaLabel="거래"
        columns={columns}
        rows={rows}
        getRowKey={(trade, index) => `${tradeKey(trade)}|${index}`}
        rowData={() => ({ "data-testid": "phone-bt-trade-row" })}
        sort={{ key: view.sort, direction: view.descending ? "desc" : "asc" }}
        onSortChange={(next) => {
          if (isTradeSort(next.key)) setView((prev) => sortedBy(prev, next.key));
        }}
        onRowClick={(trade) => onOpen(result.trades.indexOf(trade))}
      />
    </div>
  );
}

export function PhoneBacktestWindows({
  windows,
  benchName,
}: {
  readonly windows: readonly WindowReturn[];
  readonly benchName: string | null;
}) {
  if (windows.length === 0) return null;
  const columns: readonly [PhoneTableColumn<WindowReturn>, ...PhoneTableColumn<WindowReturn>[]] = [
    { key: "span", label: "구간", render: (item) => `${item.from.slice(2, 7).replace("-", ".")}–${item.to.slice(2, 7).replace("-", ".")}` },
    { key: "strategy", label: "전략", width: 82, numeric: true, render: (item) => <Tone value={item.returnPct / 100} /> },
    ...(benchName
      ? [
          {
            key: "bench",
            label: benchName,
            width: 82,
            numeric: true,
            render: (item: WindowReturn) => <Tone value={item.benchPct === null ? null : item.benchPct / 100} />,
          },
        ]
      : []),
  ];
  return (
    <PhoneTable
      flow
      density="compact"
      className="phone-bt-windows"
      ariaLabel="구간별 수익률"
      columns={columns}
      rows={windows}
      getRowKey={(item) => String(item.index)}
    />
  );
}
