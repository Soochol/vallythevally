import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { fetchQuotes } from "../../api/userData";
import { useUiStore, useVenue } from "../../stores/ui";
import { EmptyState } from "../overlay/State";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { SymbolName } from "../list/listRow";
import { PHONE_COLUMN_WIDTH, PhoneTable, type PhoneTableColumn, StockPriceCell, StockRateCell, TableValue } from "../phone-ui";
import { formatMillionWonCompact } from "../../lib/format";
import { PhoneScreener } from "../screener/PhoneScreener";
import { InlineSearch } from "../search/SearchDialog";
import { useKeyboardOpen } from "./useKeyboardOpen";
import "./phoneFind.css";

const RECENT_QUOTES_STALE_MS = 15_000;

type RecentSymbolsProps = Pick<PhoneScreenProps, "liveActive" | "scrollRef" | "onOpenStock">;

interface RecentRow {
  readonly code: SymbolCode;
  readonly name: string;
  readonly quote?: Quote;
}

const savedPriceOf = (quote: Quote | undefined) => ({ price: quote?.price ?? null, changeRate: quote?.changeRate ?? null });

const RECENT_COLUMNS: readonly [PhoneTableColumn<RecentRow>, ...PhoneTableColumn<RecentRow>[]] = [
  { key: "name", label: "종목", render: (row) => <span data-symbol-name=""><SymbolName name={row.name} /></span> },
  {
    key: "price",
    label: "현재가",
    numeric: true,
    width: PHONE_COLUMN_WIDTH.price,
    render: (row) => <StockPriceCell code={row.code} saved={savedPriceOf(row.quote)} />,
  },
  {
    key: "changeRate",
    label: "등락률",
    numeric: true,
    width: PHONE_COLUMN_WIDTH.rate,
    render: (row) => <StockRateCell saved={savedPriceOf(row.quote)} />,
  },
  {
    key: "tradedValue",
    label: "거래대금",
    numeric: true,
    width: PHONE_COLUMN_WIDTH.amount,
    render: (row) => (
      <TableValue text={row.quote?.tradedMillionWon === undefined ? null : formatMillionWonCompact(row.quote.tradedMillionWon)} />
    ),
  },
];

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
          <PhoneTable
            flow
            density="compact"
            ariaLabel="최근 본 종목"
            columns={RECENT_COLUMNS}
            rows={codes.map((code) => ({ code, name: infoByCode.get(code)?.name ?? code, quote: quoteByCode.get(code) }))}
            getRowKey={(row) => row.code}
            rowData={(row) => ({ "data-recent-symbol": row.code })}
            onRowClick={(row) => onOpenStock(row.code, { context: { listSymbols: codes, previewName: row.name } })}
          />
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
