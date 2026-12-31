import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { getJson } from "../../api/http";
import { formatPercent } from "../../lib/format";
import { isEtfOrEtn, isStockCode, KIND_LABEL, MARKET_LABEL } from "../../lib/symbol";
import { shownVenue } from "../../lib/venue";
import { useVenue } from "../../stores/ui";
import { CompanyMark } from "../list/SymbolMark";
import { StockPageLink } from "../page-rail/StockPageLink";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";

export function QuoteValue({ quote, large = false }: { quote: Quote | undefined; large?: boolean }) {
  const color = quote && quote.changeRate > 0 ? "text-up" : quote && quote.changeRate < 0 ? "text-down" : "text-text-2";
  return <span className="flex items-baseline justify-end gap-2 tabular-nums">
    <span className={`text-text ${large ? "text-l font-medium" : ""}`} aria-label="현재가">{quote ? quote.price.toLocaleString("ko-KR") : "—"}</span>
    <span className={`min-w-[60px] text-right font-medium ${color}`} aria-label="등락률">{quote ? formatPercent(quote.changeRate) : "—"}</span>
  </span>;
}

export const PREVIEW_BARS_DELAY_MS = 250;

function useSettled(target: string, delayMs: number): boolean {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(target), delayMs);
    return () => clearTimeout(timer);
  }, [target, delayMs]);
  return settled === target;
}

export const hasStockPage = (info: SymbolInfo): boolean => isStockCode(info.code) && !isEtfOrEtn(info.kind);

export function SearchPreview({ info, quote, onOpenPage }: { info: SymbolInfo; quote: Quote | undefined; onOpenPage: () => void }) {
  const venue = shownVenue(info.code, useVenue(), info);
  const settled = useSettled(`${info.code}|${venue}`, PREVIEW_BARS_DELAY_MS);
  const trend = useQuery({
    enabled: settled,
    queryKey: ["search-trend", info.code, venue],
    queryFn: ({ signal }) => getJson<BarsPage>(`/api/bars?${new URLSearchParams({ symbol: info.code, period: "D", limit: "60", ...(venue === null ? {} : { venue }) })}`, signal),
    staleTime: 60_000,
  });
  const bars = trend.data ? [...trend.data.bars, ...(trend.data.current ? [trend.data.current] : [])].slice(-60) : [];
  const values = bars.map((bar) => bar.c);
  const low = Math.min(...values);
  const range = Math.max(...values) - low || 1;
  const points = values.map((v, i) => `${4 + i * 252 / Math.max(1, values.length - 1)},${92 - (v - low) * 84 / range}`).join(" ");
  return <aside aria-label="종목 미리보기" className="w-[280px] flex-none space-y-4 overflow-y-auto border-l border-line p-4 phone:hidden">
    <div className="flex items-center gap-2"><CompanyMark code={info.code} name={info.name} size="list" /><div className="min-w-0"><h3 className="text-l font-medium">{info.name}</h3><p className="text-xs text-text-3">{info.code} · {MARKET_LABEL[info.market]} · {KIND_LABEL[info.kind]}</p></div></div>
    <QuoteValue quote={quote} large />
    <div><p className="mb-2 text-xs text-text-3">60일 추세</p>
      {trend.isPending ? <Skeleton label="추세 불러오는 중" /> : trend.isError ? <ErrorState message="추세를 받지 못했습니다" retry={() => void trend.refetch()} /> : values.length === 0 ? <EmptyState title="일봉이 없습니다">다른 종목을 골라 보세요.</EmptyState> : <svg role="img" aria-label={`${info.name} 60일 추세`} viewBox="0 0 260 100" className={`w-full ${values.at(-1)! > values[0]! ? "text-up" : values.at(-1)! < values[0]! ? "text-down" : "text-text-2"}`}><polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>}
    </div>
    {hasStockPage(info) && <StockPageLink code={info.code} className="btn w-full" onOpen={onOpenPage} />}
  </aside>;
}
