import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type Ref, useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { usePublicMode } from "../../api/serverMode";
import { fetchQuotes } from "../../api/userData";
import { isIndexCode } from "../../lib/symbol";
import { useVenue } from "../../stores/ui";
import { useElementSize } from "../heatmap-page/useElementSize";
import { layoutPulse, pulseLeadOf } from "./pulseModel";

const PULSE_CODE_LIMIT = 60;
const PULSE_REFRESH_MS = 60_000;
const NAMED_RADIUS = 17;
const NAME_LETTER_PX = 13;

export function PhoneWatchPulse({ codes, liveActive, boxRef }: { readonly codes: readonly SymbolCode[]; readonly liveActive: boolean; readonly boxRef: Ref<HTMLElement> }) {
  const venue = useVenue();
  const publicMode = usePublicMode();
  const fieldRef = useRef<HTMLDivElement>(null);
  const { w, h } = useElementSize(fieldRef);
  const stocks = useMemo(() => codes.filter((code) => !isIndexCode(code)).slice(0, PULSE_CODE_LIMIT), [codes]);
  const infos = useSymbolInfos(stocks);
  const quotes = useQuery({
    queryKey: ["phone-watch", "pulse", venue, stocks.join(",")] as const,
    queryFn: ({ signal }) => fetchQuotes(stocks, venue, signal),
    enabled: liveActive && stocks.length > 0,
    placeholderData: keepPreviousData,
    staleTime: PULSE_REFRESH_MS,
    refetchInterval: liveActive && !publicMode ? PULSE_REFRESH_MS : false,
  }).data;
  const pulse = useMemo(() => {
    const names = new Map(infos.map((info) => [info.code, info.name] as const));
    return (quotes ?? [])
      .filter((quote) => Number.isFinite(quote.changeRate))
      .map((quote) => ({ code: quote.symbol, name: names.get(quote.symbol) ?? quote.symbol, changeRate: quote.changeRate, tradedMillionWon: quote.tradedMillionWon ?? 0 }));
  }, [quotes, infos]);
  const dots = useMemo(() => layoutPulse(pulse, w, h), [pulse, w, h]);

  return (
    <section ref={boxRef} className="phone-watch-pulse" aria-label="관심종목 등락" data-testid="phone-watch-pulse">
      <h2 className="phone-lead">{pulse.length === 0 ? "관심종목 등락" : pulseLeadOf(pulse)}</h2>
      <div ref={fieldRef} className="phone-watch-pulse-field" aria-hidden="true">
        {dots.map((dot) => (
          <span
            key={dot.code}
            className="phone-watch-pulse-dot"
            data-direction={dot.changeRate > 0 ? "up" : dot.changeRate < 0 ? "down" : "flat"}
            style={{ left: dot.x, top: dot.y, width: dot.radius * 2, height: dot.radius * 2 }}
          >
            {dot.radius >= NAMED_RADIUS && dot.name.slice(0, Math.floor((dot.radius * 2 - 4) / NAME_LETTER_PX))}
          </span>
        ))}
      </div>
      <div className="phone-watch-pulse-axis" aria-hidden="true">
        <span>내림</span>
        <span>0%</span>
        <span>오름</span>
      </div>
    </section>
  );
}
