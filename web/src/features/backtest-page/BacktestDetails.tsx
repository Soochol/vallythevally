import { useEffect, useMemo, useState } from "react";
import { fetchBacktestTrace } from "../../api/backtest";
import type { BacktestMonth } from "../../api/generated/BacktestMonth";
import type { BacktestParamValue } from "../../api/generated/BacktestParamValue";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestTrace } from "../../api/generated/BacktestTrace";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { ApiRequestError } from "../../api/http";
import { useLinkSymbol, useSendSymbol } from "../pages/sendSymbol";
import { TraceChart } from "./TraceChart";

export const TRADES_PER_PAGE = 50;

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

const pct = (value: number | null | undefined, digits = 1) => (value === null || value === undefined || !Number.isFinite(value) ? "—" : `${(value * 100).toFixed(digits)}%`);

function level(value: number): number {
  const size = Math.abs(value);
  if (size < 0.005) return 0;
  if (size < 0.02) return 1;
  if (size < 0.05) return 2;
  if (size < 0.1) return 3;
  return 4;
}

function MonthCell({ value }: { value: number | undefined }) {
  if (value === undefined) return <td className="bt-month" data-empty="" />;
  return (
    <td className="bt-month bt-num" data-dir={value > 0 ? "up" : value < 0 ? "down" : undefined} data-level={level(value)} data-value={value}>
      {pct(value)}
    </td>
  );
}

export function MonthlyTable({ months }: { months: BacktestMonth[] }) {
  const years = useMemo(() => {
    const byYear = new Map<number, Map<number, number>>();
    for (const m of months) {
      const row = byYear.get(m.year) ?? new Map<number, number>();
      row.set(m.month, m.value);
      byYear.set(m.year, row);
    }
    return [...byYear.entries()].sort((a, b) => b[0] - a[0]);
  }, [months]);
  if (years.length === 0) return null;
  return (
    <section className="bt-section" aria-label="월별 수익률">
      <h2 className="bt-section-title">월별 수익률</h2>
      <div className="bt-scroll">
        <table className="bt-months">
          <thead>
            <tr>
              <th scope="col">년</th>
              {MONTHS.map((m) => (
                <th key={m} scope="col">
                  {m}월
                </th>
              ))}
              <th scope="col">연간</th>
            </tr>
          </thead>
          <tbody>
            {years.map(([year, row]) => {
              const total = [...row.values()].reduce((acc, v) => acc * (1 + v), 1) - 1;
              return (
                <tr key={year} data-year={year}>
                  <th scope="row" className="bt-num">
                    {year}
                  </th>
                  {MONTHS.map((m) => (
                    <MonthCell key={m} value={row.get(m)} />
                  ))}
                  <MonthCell value={total} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const REASON: Record<NonNullable<BacktestTrade["reason"]>, string> = {
  signal: "신호",
  stop_loss: "손절",
  take_profit: "익절",
  trailing_stop: "트레일링",
  time_stop: "시간",
  rebalance: "리밸런싱",
};

const price = (value: number | null) => (value === null ? "—" : Math.round(value).toLocaleString("ko-KR"));

const tradeKey = (t: BacktestTrade) => `${t.code}|${t.entryDate}`;

export function TradesTable({ result, selected, onSelect }: { result: BacktestResult; selected: BacktestTrade | null; onSelect: (trade: BacktestTrade) => void }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(result.trades.length / TRADES_PER_PAGE));
  useEffect(() => setPage(0), [result]);
  const shown = result.trades.slice(page * TRADES_PER_PAGE, (page + 1) * TRADES_PER_PAGE);
  if (result.trades.length === 0) return <p className="bt-muted">거래가 없습니다.</p>;
  return (
    <section className="bt-section" aria-label="거래 내역">
      <h2 className="bt-section-title">
        거래 내역 <span className="bt-muted bt-num">{result.tradeCount > result.trades.length ? `최근 ${result.trades.length.toLocaleString("ko-KR")}건 / 전체 ${result.tradeCount.toLocaleString("ko-KR")}건` : `${result.tradeCount.toLocaleString("ko-KR")}건`}</span>
      </h2>
      <div className="bt-scroll">
        <table className="bt-trades">
          <thead>
            <tr>
              <th scope="col">종목</th>
              <th scope="col">진입</th>
              <th scope="col">진입가</th>
              <th scope="col">청산</th>
              <th scope="col">청산가</th>
              <th scope="col">수익률</th>
              <th scope="col">사유</th>
              <th scope="col">보유</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => {
              const active = selected !== null && tradeKey(selected) === tradeKey(t);
              return (
                <tr
                  key={tradeKey(t)}
                  tabIndex={0}
                  aria-selected={active}
                  data-code={t.code}
                  onClick={() => onSelect(t)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onSelect(t);
                  }}
                >
                  <td>
                    <span className="bt-trade-name">{t.name || t.code}</span> <span className="bt-muted bt-num">{t.code}</span>
                  </td>
                  <td className="bt-num">{t.entryDate}</td>
                  <td className="bt-num">{price(t.entryPrice)}</td>
                  <td className="bt-num">{t.exitDate ?? "보유 중"}</td>
                  <td className="bt-num">{price(t.exitPrice)}</td>
                  <td className="bt-num" data-dir={t.returnPct === null ? undefined : t.returnPct > 0 ? "up" : t.returnPct < 0 ? "down" : undefined}>
                    {t.returnPct === null ? "—" : `${t.returnPct.toFixed(2)}%`}
                  </td>
                  <td>{t.reason ? (t.label ?? REASON[t.reason]) : "—"}</td>
                  <td className="bt-num">{t.barsHeld}봉</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav className="bt-pager" aria-label="거래 내역 쪽">
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
            이전
          </button>
          <span className="bt-num" aria-live="polite">
            {page + 1} / {pages}쪽
          </span>
          <button type="button" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
            다음
          </button>
        </nav>
      )}
    </section>
  );
}

export function TracePanel({ source, params, trade, trades }: { source: string; params: BacktestParamValue[]; trade: BacktestTrade; trades: BacktestTrade[] }) {
  const [trace, setTrace] = useState<BacktestTrace | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const send = useSendSymbol();
  useEffect(() => {
    const controller = new AbortController();
    setFailure(null);
    fetchBacktestTrace({ source, params, code: trade.code }, controller.signal).then(
      (loaded) => setTrace(loaded),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setFailure(error instanceof ApiRequestError ? error.message : "타점을 불러오지 못했습니다");
      },
    );
    return () => controller.abort();
  }, [source, params, trade.code]);
  const marks = useMemo(() => trades.filter((t) => t.code === trade.code), [trades, trade.code]);
  const ready = trace !== null && trace.code === trade.code;
  return (
    <section className="bt-section bt-trace" aria-label="타점 차트">
      <header className="bt-trace-head">
        <h2 className="bt-section-title">
          {trade.name || trade.code} <span className="bt-muted bt-num">{trade.code}</span>
        </h2>
        <button type="button" className="bt-tool" onClick={() => send({ code: trade.code, name: trade.name || undefined })}>
          차트에서 열기
        </button>
      </header>
      {failure && (
        <p className="bt-banner bt-banner-danger" role="alert">
          {failure}
        </p>
      )}
      {ready ? <TraceChart trace={trace} trades={marks} focus={trade} /> : !failure && <p className="bt-muted">타점을 불러오는 중…</p>}
    </section>
  );
}

export function useTradeSelection(result: BacktestResult | null) {
  const [selected, setSelected] = useState<BacktestTrade | null>(null);
  const link = useLinkSymbol();
  useEffect(() => {
    if (!result || !selected) return;
    if (!result.trades.some((t) => tradeKey(t) === tradeKey(selected))) setSelected(null);
  }, [result, selected]);
  const select = (trade: BacktestTrade) => {
    setSelected(trade);
    link({ code: trade.code, name: trade.name || undefined });
  };
  return { selected, select };
}
