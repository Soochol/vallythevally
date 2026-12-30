import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect } from "react";
import { useEtfFund } from "../../api/etf";
import { useFinancials } from "../../api/financials";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useIndexMembers } from "../../api/indexMembers";
import { fetchInvestorDays } from "../../api/investors";
import { useFundamentals, useSymbolInfo } from "../../api/queries";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstDateOf } from "../../chart/barJump";
import { formatPercent, formatPrice, formatSignedMillionWonCompact } from "../../lib/format";
import { shiftDays } from "../../lib/kstDate";
import { isExpectedQuote } from "../../lib/expectedQuote";
import { isEtfOrEtn } from "../../lib/symbol";
import { isVisitor } from "../../stores/persist";
import { useWatchQuote } from "../../stores/watchQuote";
import { useDayQuote } from "../market-window/MarketHead";
import { toneOf } from "../market-page/marketFormat";
import { useShownReasons } from "../move-reason/useShownReasons";
import { cardBadges, formatShareCount, formatSignedWon, netBuying, stockFigures, yearRange, yearResults } from "./symbolCardModel";
import "./symbol-card.css";

const INVESTOR_SPAN_DAYS = 20;
const INVESTOR_STALE_MS = 60_000;
const SHOWN_HOLDINGS = 4;
const BPS_PER_PERCENT = 100;

interface SymbolCardProps {
  readonly code: SymbolCode;
  readonly onRendered: () => void;
}

const Section = ({ name, value, children }: { readonly name?: string; readonly value?: string; readonly children?: ReactNode }) => (
  <section className="sc-section">
    {name !== undefined && <div className="sc-line"><span>{name}</span>{value !== undefined && <b>{value}</b>}</div>}
    {children}
  </section>
);

function useRecentInvestorDays(code: SymbolCode) {
  const origin = useServerClock((state) => state.serverTimeOrigin);
  const today = kstDateOf(Math.floor(serverNow(origin) / 1000));
  return useQuery({
    queryKey: ["symbol-card", "investor-days", code, today],
    queryFn: ({ signal }) => fetchInvestorDays(code, shiftDays(today, -INVESTOR_SPAN_DAYS), today, "amount", signal),
    staleTime: INVESTOR_STALE_MS,
    enabled: !isVisitor(),
    retry: false,
  });
}

function useNewestPrice(code: SymbolCode, venue: "combined" | "krx", enabled: boolean): { readonly price: number | null; readonly rate: number | null } {
  const day = useDayQuote(code, venue, enabled);
  const { quote } = useWatchQuote(code);
  if (quote !== undefined && !isExpectedQuote(quote) && quote.t > (day.tradedAt ?? 0)) return { price: quote.price, rate: quote.changeRate };
  return { price: day.price, rate: day.price !== null && day.previousClose ? (day.price / day.previousClose - 1) * 100 : null };
}

function Reason({ code }: { readonly code: SymbolCode }) {
  const shown = useShownReasons(code, null);
  const reason = shown.kind === "found" ? shown.card.rows[0] : undefined;
  if (reason === undefined) return null;
  return <p className="sc-reason">{reason.message}<small>{reason.label} {reason.since}</small></p>;
}

function YearResults({ code }: { readonly code: SymbolCode }) {
  const years = yearResults(useFinancials(code, "Y", true).data, useFinancials(code, "Q", true).data);
  if (years.length === 0) return null;
  return (
    <section className="sc-section sc-years" data-testid="symbol-card-years">
      <div className="sc-line"><span>매출(옅은 막대)과 영업이익</span></div>
      <div className="sc-year-row">
        {years.map(({ year, until, profit, revenueHeight, profitHeight }) => (
          <div key={year}>
            <i>
              <u style={{ height: `${revenueHeight * 100}%` }} />
              <u data-profit="" data-loss={profit < 0 ? "" : undefined} style={{ height: `${profitHeight * 70}%` }} />
            </i>
            <b data-tone={profit < 0 ? "down" : undefined}>{formatSignedWon(profit)}</b>
            {year}
            {until !== null && <small>{until}</small>}
          </div>
        ))}
      </div>
    </section>
  );
}

function FundFacts({ code, marketCap }: { readonly code: SymbolCode; readonly marketCap: number | null }) {
  const detail = useEtfFund(isVisitor() ? null : code).data;
  const holdings = (detail?.holdings ?? []).toSorted((a, b) => b.weightBps - a.weightBps).slice(0, SHOWN_HOLDINGS);
  const largest = holdings[0]?.weightBps ?? 1;
  return (
    <>
      <section className="sc-section sc-figures">
        {marketCap !== null && <div>시가총액<b>{formatSignedWon(marketCap)}</b></div>}
        {detail && <div>운용사<b>{detail.fund.issuer}</b></div>}
        {detail && <div data-wide="">기초지수<b>{detail.fund.benchmark}</b></div>}
      </section>
      {holdings.length > 0 && (
        <Section name="담은 종목">
          {holdings.map((holding) => (
            <div key={holding.code} className="sc-holding">
              <span>{holding.name}</span>
              <i><u style={{ width: `${(holding.weightBps / largest) * 100}%` }} /></i>
              <b>{(holding.weightBps / BPS_PER_PERCENT).toFixed(1)}%</b>
            </div>
          ))}
        </Section>
      )}
    </>
  );
}

export function SymbolCard({ code, onRendered }: SymbolCardProps) {
  const info = useSymbolInfo(code).data;
  const members = useIndexMembers().data;
  const { price, rate } = useNewestPrice(code, info?.nxtEnabled ? "combined" : "krx", info !== undefined);
  const facts = useFundamentals(code).data;
  const investors = useRecentInvestorDays(code).data;
  useLayoutEffect(onRendered);

  const range = yearRange(price, facts);
  const buying = netBuying(investors?.days ?? []);
  const isFund = info !== undefined && isEtfOrEtn(info.kind);
  const { listedShares = null, floatingShares, floatingRate } = facts ?? {};

  return (
    <div className="sc" data-testid="symbol-card">
      <div className="sc-top">
        <b>{info?.name ?? code}</b>
        {price !== null && <span data-tone={rate === null ? undefined : toneOf(rate)}>{formatPrice(price, false)}{rate !== null && ` ${formatPercent(rate)}`}</span>}
      </div>
      {info && <div className="sc-badges" data-testid="symbol-card-badges">{cardBadges(info, members).map(({ text, off }) => <i key={text} data-off={off ? "" : undefined}>{text}</i>)}</div>}
      {info && !isFund && <Reason code={code} />}
      {range && (
        <Section name="52주" value={range.story}>
          <div className="sc-range"><i style={{ left: `${range.spot * 100}%` }} /></div>
          <div className="sc-line"><span>최저 {formatPrice(range.low, false)}</span><span>최고 {formatPrice(range.high, false)}</span></div>
        </Section>
      )}
      {buying.length > 0 && (
        <Section name={`최근 ${buying[0]!.heights.length}일 순매수`}>
          {buying.map(({ name, totalMillionWon, heights }) => (
            <div key={name} className="sc-buying">
              <span>{name}</span>
              <div>{heights.map((height, index) => <i key={index}><u data-side={height < 0 ? "sell" : "buy"} style={{ height: `${Math.abs(height) * 50}%` }} /></i>)}</div>
              <b data-tone={toneOf(totalMillionWon)}>{formatSignedMillionWonCompact(totalMillionWon)}</b>
            </div>
          ))}
        </Section>
      )}
      {floatingShares !== undefined && floatingRate !== undefined ? (
        <Section name="유통주식" value={`${formatShareCount(floatingShares)} · ${floatingRate.toFixed(1)}%`}>
          <div className="sc-float"><i style={{ width: `${Math.min(100, floatingRate)}%` }} /></div>
          {listedShares !== null && <div className="sc-line"><span /><span>상장 {formatShareCount(listedShares)}</span></div>}
        </Section>
      ) : listedShares !== null && <Section name="상장주식" value={formatShareCount(listedShares)} />}
      {isFund ? <FundFacts code={code} marketCap={facts?.marketCap ?? null} /> : facts && (
        <section className="sc-section sc-figures">{stockFigures(facts).map(([name, value]) => <div key={name}>{name}<b>{value}</b></div>)}</section>
      )}
      {info && !isFund && <YearResults code={code} />}
    </div>
  );
}
