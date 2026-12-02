import { useEffect, useMemo, useRef, useState } from "react";
import { fetchBacktestTrace } from "../../api/backtest";
import type { BacktestParamValue } from "../../api/generated/BacktestParamValue";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestTrace } from "../../api/generated/BacktestTrace";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { ApiRequestError } from "../../api/http";
import { useLinkSymbol, useSendSymbol } from "../pages/sendSymbol";
import { direction } from "./compare";
import { isTypingTarget } from "../../lib/typingTarget";
import { keyAction, keysBlocked } from "./keys";
import { pageOf, reasonText, sortedBy, tradeKey, type ReasonCount, type SortKey, type TradeView } from "./trades";
import { TraceChart } from "./TraceChart";

export const TRADES_PER_PAGE = 50;

const price = (value: number | null) => (value === null ? "—" : Math.round(value).toLocaleString("ko-KR"));

const COLUMNS: Array<{ label: string; sort?: SortKey }> = [
  { label: "종목", sort: "name" },
  { label: "진입", sort: "entry" },
  { label: "진입가" },
  { label: "청산", sort: "exit" },
  { label: "청산가" },
  { label: "수익률", sort: "return" },
  { label: "사유", sort: "reason" },
  { label: "보유", sort: "held" },
];

interface TradesTableProps {
  result: BacktestResult;
  listed: BacktestTrade[];
  counts: ReasonCount[];
  view: TradeView;
  onView: (view: TradeView) => void;
  selected: BacktestTrade | null;
  onSelect: (trade: BacktestTrade) => void;
  month: string | null;
  onClearMonth: () => void;
  keysLive: () => boolean;
}

export function TradesTable({ result, listed, counts, view, onView, selected, onSelect, month, onClearMonth, keysLive }: TradesTableProps) {
  const [page, setPage] = useState(0);
  const [pagedFor, setPagedFor] = useState(listed);
  if (pagedFor !== listed) {
    setPagedFor(listed);
    setPage(pageOf(listed, selected, TRADES_PER_PAGE) ?? 0);
  }
  const selectedKey = selected ? tradeKey(selected) : null;
  const [followed, setFollowed] = useState(selectedKey);
  if (followed !== selectedKey) {
    setFollowed(selectedKey);
    const at = pageOf(listed, selected, TRADES_PER_PAGE);
    if (at !== null) setPage(at);
  }
  const body = useRef<HTMLTableSectionElement>(null);
  const inView = counts.reduce((sum, c) => sum + c.count, 0).toLocaleString("ko-KR");
  const pages = Math.max(1, Math.ceil(listed.length / TRADES_PER_PAGE));
  const shown = listed.slice(page * TRADES_PER_PAGE, (page + 1) * TRADES_PER_PAGE);
  const move = (from: number, by: number) => {
    const next = listed[from + by];
    if (!next) return;
    onSelect(next);
    requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('tr[aria-selected="true"]')?.focus());
  };
  const onTradeKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    onTradeKey.current = (event) => {
      if (keysBlocked(event) || !keysLive()) return;
      const action = keyAction(event, isTypingTarget(event.target));
      if (action?.kind !== "trade") return;
      event.preventDefault();
      move(selectedKey === null ? -1 : listed.findIndex((row) => tradeKey(row) === selectedKey), action.by);
    };
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onTradeKey.current(event);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);
  if (result.trades.length === 0) return <p className="bt-muted">거래가 없습니다.</p>;
  const loaded = result.tradeCount > result.trades.length ? `불러온 최근 ${result.trades.length.toLocaleString("ko-KR")}건 가운데 ` : "";
  return (
    <section className="bt-section" aria-label="거래 내역">
      <h2 className="bt-section-title">
        거래 내역 <span className="bt-muted bt-num">{result.tradeCount > result.trades.length ? `최근 ${result.trades.length.toLocaleString("ko-KR")}건 / 전체 ${result.tradeCount.toLocaleString("ko-KR")}건` : `${result.tradeCount.toLocaleString("ko-KR")}건`}</span>
      </h2>
      {month !== null && (
        <p className="bt-filter-row">
          <span className="bt-num">
            {loaded}
            {month}에 진입하거나 청산한 거래 {inView}건
          </span>
          <button type="button" className="bt-tool" onClick={onClearMonth}>
            {month} 거르기 풀기
          </button>
        </p>
      )}
      <div className="bt-chips" role="group" aria-label="청산 사유로 거르기">
        <button type="button" className="bt-chip" aria-pressed={view.reason === null} onClick={() => onView({ ...view, reason: null })}>
          전체 <span className="bt-num">{inView}</span>
        </button>
        {counts.map((c) => (
          <button key={c.key} type="button" className="bt-chip" data-reason={c.key} aria-pressed={view.reason === c.key} onClick={() => onView({ ...view, reason: view.reason === c.key ? null : c.key })}>
            {c.label} <span className="bt-num">{c.count.toLocaleString("ko-KR")}</span>
          </button>
        ))}
      </div>
      <div className="bt-scroll">
        <table className="bt-trades">
          <thead>
            <tr>
              {COLUMNS.map((column) => {
                const sort = column.sort;
                if (!sort) return <th key={column.label} scope="col">{column.label}</th>;
                const active = view.sort === sort;
                return (
                  <th key={column.label} scope="col" aria-sort={active ? (view.descending ? "descending" : "ascending") : "none"}>
                    <button type="button" className="bt-sort" onClick={() => onView(sortedBy(view, sort))}>
                      {column.label}
                      <span aria-hidden="true">{active ? (view.descending ? " ▼" : " ▲") : ""}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody ref={body}>
            {shown.map((t) => {
              const key = tradeKey(t);
              return (
                <tr
                  key={key}
                  tabIndex={0}
                  aria-selected={key === selectedKey}
                  data-code={t.code}
                  onClick={() => onSelect(t)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      move(listed.findIndex((row) => tradeKey(row) === key), event.key === "ArrowDown" ? 1 : -1);
                      return;
                    }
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
                  <td className="bt-num" data-dir={direction(t.returnPct)}>
                    {t.returnPct === null ? "—" : `${t.returnPct.toFixed(2)}%`}
                  </td>
                  <td>{reasonText(t)}</td>
                  <td className="bt-num">{t.barsHeld}봉</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {listed.length === 0 && <p className="bt-muted">고른 조건에 맞는 거래가 없습니다.</p>}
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
      <p className="bt-trace-summary bt-num">
        {trade.entryDate} 진입 {price(trade.entryPrice)} → {trade.exitDate ? `${trade.exitDate} ${reasonText(trade)} ${price(trade.exitPrice)}` : "보유 중"} · <span data-dir={direction(trade.returnPct)}>{trade.returnPct === null ? "—" : `${trade.returnPct.toFixed(2)}%`}</span> · {trade.barsHeld}봉
      </p>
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
