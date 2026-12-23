import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import { useSymbolInfo } from "../../api/queries";
import { daySummaryQueryKey, fetchDaySummary } from "../../api/userData";
import type { WindowId } from "../../layout/kinds";
import { useExpectedQuote } from "../../stores/liveExpected";
import { useWindowVisible } from "../workspace/windowVisibility";
import { InlineSymbolInput } from "./InlineSymbolInput";
import { SymbolHead } from "./SymbolHead";

export function useDayQuote(code: SymbolCode, venue: Venue, enabled = true) {
  const summary = useQuery({
    queryKey: daySummaryQueryKey(code, venue),
    queryFn: ({ signal }) => fetchDaySummary(code, venue, signal),
    staleTime: 60_000,
    enabled,
  });
  return {
    price: summary.data?.price ?? null,
    previousClose: summary.data?.previousClose ?? null,
    volume: summary.data?.volume ?? null,
    tradedAt: summary.data?.t ?? null,
    updatedAt: summary.dataUpdatedAt,
  };
}

interface Props {
  readonly windowId: WindowId;
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly lastPrice?: number | null;
  readonly priceWithheld?: boolean;
  readonly previousClose?: number | null;
  readonly badges?: boolean;
  readonly trailing?: ReactNode;
}

export function MarketSymbolName({ windowId, code }: { readonly windowId: WindowId; readonly code: SymbolCode }) {
  const info = useSymbolInfo(code).data;
  const name = info?.name ?? null;
  return <InlineSymbolInput windowId={windowId} code={code} name={name} className="mw-head-name" testId="market-symbol-name" />;
}

export function MarketHead({ windowId, code, venue, lastPrice, priceWithheld = false, previousClose, badges = false, trailing }: Props) {
  const info = useSymbolInfo(code).data;
  const quote = useDayQuote(code, venue);
  const expected = useExpectedQuote(code, venue, useWindowVisible());
  const shownPrice = expected?.price ?? (priceWithheld ? null : lastPrice ?? quote.price);
  const shownPreviousClose = expected === null ? previousClose ?? quote.previousClose : expected.price - expected.change;
  return (
    <SymbolHead windowId={windowId} code={code} name={info?.name ?? null} lastPrice={shownPrice} previousClose={shownPreviousClose} expected={expected !== null}
      nxtTraded={badges && info?.nxtEnabled === true} marginRate={badges ? info?.marginRate : undefined} mock={false} testIdPrefix="market-symbol" trailing={trailing} />
  );
}
