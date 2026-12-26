import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { fetchQuotes } from "../../api/userData";
import { useUiStore, useVenue } from "../../stores/ui";
import { EmptyState } from "../overlay/State";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { PhoneStockRow } from "../phone-ui";
import { PhoneScreener } from "../screener/PhoneScreener";
import { InlineSearch } from "../search/SearchDialog";
import { useKeyboardOpen } from "./useKeyboardOpen";
import "./phoneFind.css";

const RECENT_QUOTES_STALE_MS = 15_000;

type RecentSymbolsProps = Pick<PhoneScreenProps, "liveActive" | "scrollRef" | "onOpenStock">;

function RecentSymbols({
  liveActive,
  scrollRef,
  onOpenStock,
}: RecentSymbolsProps) {
  const recent = useUiStore((state) => state.prefs.recentSymbols);
  const venue = useVenue();
  const codes = useMemo<readonly SymbolCode[]>(() => [...new Set(recent)], [recent]);
  const infos = useSymbolInfos(codes, { enabled: liveActive });
  const infoByCode = useMemo(() => new Map(infos.map((info) => [info.code, info])), [infos]);
  const quotes = useQuery({
    queryKey: ["phone-find", codes.join(","), venue],
    queryFn: ({ signal }) => fetchQuotes(codes, venue, signal),
    enabled: liveActive && codes.length > 0,
    staleTime: RECENT_QUOTES_STALE_MS,
  });
  const quoteByCode = useMemo(() => new Map((quotes.data ?? []).map((quote) => [quote.symbol, quote])), [quotes.data]);

  return (
    <div ref={scrollRef} className="phone-shell-scroll">
      <section aria-label="최근 본 종목" className="phone-find-recent">
        <h2 className="phone-find-label">최근 본 종목</h2>
        {codes.length === 0 ? (
          <EmptyState kind="none" title="최근 본 종목이 없습니다" />
        ) : (
          codes.map((code) => {
            const name = infoByCode.get(code)?.name ?? code;
            const quote = quoteByCode.get(code);
            return (
              <PhoneStockRow
                key={code}
                code={code}
                name={name}
                kind={infoByCode.get(code)?.kind}
                saved={{ price: quote?.price ?? null, changeRate: quote?.changeRate ?? null }}
                data-recent-symbol={code}
                onClick={() => onOpenStock(code, { context: { listSymbols: codes, previewName: name } })}
              />
            );
          })
        )}
      </section>
    </div>
  );
}

function FindSearch(props: RecentSymbolsProps) {
  const root = useRef<HTMLDivElement>(null);
  const keyboardOpen = useKeyboardOpen(root);
  return (
    <div ref={root} className="phone-find-search" data-keyboard={keyboardOpen ? "open" : undefined}>
      <InlineSearch idle={<RecentSymbols {...props} />} />
    </div>
  );
}

export default function PhoneFindScreen({ active, liveActive, scrollRef, section, onOpenStock }: PhoneScreenProps) {
  const screener = section === "screener";
  return (
    <div className="phone-shell-screen" data-testid="phone-find-screen" data-find-view={screener ? "screener" : "search"}>
      {screener ? (
        active && <PhoneScreener onOpenStock={onOpenStock} />
      ) : (
        <FindSearch liveActive={liveActive} scrollRef={scrollRef} onOpenStock={onOpenStock} />
      )}
    </div>
  );
}
