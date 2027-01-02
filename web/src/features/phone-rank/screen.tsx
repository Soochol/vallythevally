import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Market } from "../../api/generated/Market";
import type { NetDirection } from "../../api/generated/NetDirection";
import type { Quote } from "../../api/generated/Quote";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingMarket } from "../../api/generated/RankingMarket";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { type SavedPrice, shownPriceOf } from "../../lib/expectedQuote";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { liveQuoteOf, liveTradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook, whaleBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { ChevronIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import {
  PhoneHeaderPortal,
  type PhoneScreenProps,
  usePhoneLive,
  usePhoneShellStore,
} from "../phone-shell";
import {
  EmptyState,
  ErrorState,
  PHONE_COLUMN_WIDTH,
  PhoneTable,
  type PhoneTableSort,
  type RankFigure,
  Skeleton,
  StockPriceCell,
  StockRateCell,
  TableValue,
} from "../phone-ui";
import { useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
import {
  buildRankQuery,
  buildWhaleRankingRows,
  formatRankingFreshness,
  isRankSlice,
  marketForRankSlice,
  RANK_LIST_LIMIT,
  RANK_NOT_PREPARED_TEXT,
  RANK_UNLISTED_TEXT,
  rankAmountOf,
  rankFigureOf,
  type RankSliceId,
  type RankWhaleRow,
  selectRankQuoteCodes,
  whaleFigureOf,
} from "./rankModel";
import "./phoneRank.css";

const NOOP = () => {};
const NOOP_SUBSCRIBE = () => () => {};
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);

const MARKET_CHOICES_ALL: readonly { readonly value: RankingMarket; readonly label: string }[] = [
  { value: "all", label: "전체 시장" },
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const MARKET_CHOICES_TWO: readonly { readonly value: Market; readonly label: string }[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const PROGRAM_DIRECTION_CHOICES: readonly {
  readonly value: NetDirection;
  readonly label: string;
}[] = [
  { value: "netBuy", label: "순매수" },
  { value: "netSell", label: "순매도" },
];

function useRankQuoteLease(active: boolean, codes: readonly SymbolCode[]): void {
  useEffect(() => {
    if (!active || codes.length === 0) return;
    return quoteBook.lease(codes);
  }, [active, codes]);
}

function useLiveQuote(code: SymbolCode) {
  const entry = useSyncExternalStore(
    useCallback((listener) => quoteBook.subscribe(code, listener), [code]),
    () => quoteBook.get(code),
    () => quoteBook.get(code),
  );
  return liveQuoteOf(entry);
}

type RankColumnKey = "name" | "price" | "changeRate" | "figure";

interface RankTableRow {
  readonly rank: number;
  readonly code: SymbolCode;
  readonly name: string;
  readonly saved: SavedPrice;
  readonly figureOf: (quote: Quote | null | undefined) => RankFigure | null;
  readonly amountOf: (quote: Quote | null | undefined) => number | null;
  readonly open: () => void;
}

const FIGURE_LABEL: Readonly<Record<RankSliceId, string>> = {
  tradeAmount: "거래대금",
  gainers: "거래대금",
  losers: "거래대금",
  whale: "고래",
  program: "프로그램",
};

function RankPrice({ row }: { readonly row: RankTableRow }) {
  return <StockPriceCell code={row.code} quote={useLiveQuote(row.code)} saved={row.saved} />;
}

function RankRate({ row }: { readonly row: RankTableRow }) {
  return <StockRateCell quote={useLiveQuote(row.code)} saved={row.saved} />;
}

function RankFigureValue({ row }: { readonly row: RankTableRow }) {
  const figure = row.figureOf(useLiveQuote(row.code));
  return <TableValue text={figure?.text ?? null} direction={figure?.direction} />;
}

function rankSortValue(row: RankTableRow, key: Exclude<RankColumnKey, "name">): number | null {
  const quote = liveQuoteOf(quoteBook.get(row.code));
  if (key === "figure") return row.amountOf(quote);
  const shown = shownPriceOf(quote, row.saved);
  return key === "price" ? shown.price : shown.changeRate;
}

function sortRankRows(rows: readonly RankTableRow[], sort: PhoneTableSort<RankColumnKey> | null): readonly RankTableRow[] {
  if (sort === null) return rows;
  const factor = sort.direction === "asc" ? 1 : -1;
  const { key } = sort;
  if (key === "name") return [...rows].sort((a, b) => a.name.localeCompare(b.name, "ko-KR") * factor);
  return rows
    .map((row) => ({ row, value: rankSortValue(row, key) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) return (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0);
      return (a.value - b.value) * factor;
    })
    .map((entry) => entry.row);
}

function RankTable({ slice, rows }: { readonly slice: RankSliceId; readonly rows: readonly RankTableRow[] }) {
  const [sort, setSort] = useState<PhoneTableSort<RankColumnKey> | null>(null);
  const shown = useMemo(() => sortRankRows(rows, sort), [rows, sort]);
  return (
    <PhoneTable<RankTableRow, RankColumnKey>
      flow
      density="compact"
      ariaLabel="순위 표"
      rows={shown}
      getRowKey={(row) => row.code}
      rowData={(row) => ({ "data-rank-symbol": row.code })}
      sort={sort}
      onSortChange={setSort}
      onRowClick={(row) => row.open()}
      columns={[
        {
          key: "name",
          label: "종목",
          sortable: true,
          defaultSort: "asc",
          render: (row) => (
            <>
              <span className="phone-rank-no num">{row.rank}</span>
              <span className="phone-rank-name" data-symbol-name="">
                {row.name}
              </span>
            </>
          ),
        },
        { key: "price", label: "현재가", numeric: true, sortable: true, width: PHONE_COLUMN_WIDTH.price, render: (row) => <RankPrice row={row} /> },
        { key: "changeRate", label: "등락률", numeric: true, sortable: true, width: PHONE_COLUMN_WIDTH.rate, render: (row) => <RankRate row={row} /> },
        { key: "figure", label: FIGURE_LABEL[slice], numeric: true, sortable: true, width: PHONE_COLUMN_WIDTH.amount, render: (row) => <RankFigureValue row={row} /> },
      ]}
    />
  );
}

function RankFilterControl({
  slice,
  market,
  programDirection,
  onMarketChange,
  onProgramDirectionChange,
}: {
  readonly slice: Exclude<RankSliceId, "whale">;
  readonly market: Market | RankingMarket;
  readonly programDirection: NetDirection;
  readonly onMarketChange: (next: RankingMarket) => void;
  readonly onProgramDirectionChange: (next: NetDirection) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  const isProgram = slice === "program";
  const marketLabel =
    market === "kospi" ? "코스피" : market === "kosdaq" ? "코스닥" : "전체 시장";
  const directionLabel = programDirection === "netSell" ? "순매도" : "순매수";
  const triggerLabel = isProgram ? `${marketLabel} · ${directionLabel}` : marketLabel;

  const items: MenuItem[] = isProgram
    ? [
        { kind: "heading", label: "시장" },
        ...MARKET_CHOICES_TWO.map(
          (choice): MenuItem => ({
            kind: "radio",
            label: choice.label,
            value: choice.value,
            checked: market === choice.value,
            onSelect: () => onMarketChange(choice.value),
          }),
        ),
        { kind: "separator" },
        { kind: "heading", label: "방향" },
        ...PROGRAM_DIRECTION_CHOICES.map(
          (choice): MenuItem => ({
            kind: "radio",
            label: choice.label,
            value: choice.value,
            checked: programDirection === choice.value,
            onSelect: () => onProgramDirectionChange(choice.value),
          }),
        ),
      ]
    : MARKET_CHOICES_ALL.map(
        (choice): MenuItem => ({
          kind: "radio",
          label: choice.label,
          value: choice.value,
          checked: market === choice.value,
          onSelect: () => onMarketChange(choice.value),
        }),
      );

  return (
    <div ref={rootRef} className="phone-rank-filter-wrap">
      <button
        ref={buttonRef}
        type="button"
        className="phone-rank-filter-trigger"
        data-testid="rank-filter-trigger"
        aria-label={`순위 조건: ${triggerLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{triggerLabel}</span>
        <ChevronIcon size={14} />
      </button>
      {open && (
        <Menu
          label="순위 조건"
          items={items}
          onClose={close}
          root={rootRef}
          className="fixed max-h-[70vh] overflow-auto"
        />
      )}
    </div>
  );
}

export default function PhoneRankScreen({
  active,
  scrollRef,
  section,
  onOpenStock,
}: PhoneScreenProps) {
  const { live: liveActive, resumeCount } = usePhoneLive();
  const storedRankTab = usePhoneShellStore((state) => state.rankTab);
  const venue = useUiStore((state) => state.prefs.venue);
  const link = useFeedLink();
  const source = useMarketSource();
  const connected = link === null || link.state === "connected";
  const nowSeconds = useServerTime();

  const market = usePhoneShellStore((state) => state.rankMarket);
  const setMarket = usePhoneShellStore((state) => state.setRankMarket);
  const programDirection = usePhoneShellStore((state) => state.rankDirection);
  const setProgramDirection = usePhoneShellStore((state) => state.setRankDirection);
  const prevResumeRef = useRef(resumeCount);

  const activeSlice: RankSliceId = isRankSlice(section) ? section : storedRankTab;
  const isWhale = activeSlice === "whale";

  const ranking = useMemo<Ranking>(() => {
    const targetSlice = isWhale ? "tradeAmount" : activeSlice;
    return buildRankQuery(targetSlice, venue, market, programDirection);
  }, [isWhale, activeSlice, venue, market, programDirection]);

  const kindOn = isWhale ? true : rankingKindOn(source, ranking.kind);
  const feedEnabled = !isWhale && connected && kindOn;
  const feed = useRankingFeed(ranking, feedEnabled, liveActive, NOOP, !liveActive);
  const retryFeed = feed.retry;
  const feedStateRef = useRef({
    page: feed.page,
    error: feed.error,
    notPrepared: feed.notPrepared,
  });
  feedStateRef.current = {
    page: feed.page,
    error: feed.error,
    notPrepared: feed.notPrepared,
  };

  useEffect(() => {
    if (!liveActive) return;
    if (resumeCount === prevResumeRef.current) return;
    prevResumeRef.current = resumeCount;
    if (!feedEnabled) return;
    const { page, error, notPrepared } = feedStateRef.current;
    if (page !== null || (error !== null && !notPrepared)) {
      retryFeed();
    }
  }, [resumeCount, feedEnabled, liveActive, retryFeed]);

  const whaleSubscribe = isWhale && liveActive ? subscribeWhaleBook : NOOP_SUBSCRIBE;
  const whaleSnapshot = useSyncExternalStore(
    whaleSubscribe,
    () => whaleBook.getSnapshot(),
    () => whaleBook.getSnapshot(),
  );

  const whaleSymbolCodes = useMemo<readonly SymbolCode[]>(() => {
    if (!isWhale) return [];
    const seen = new Set<SymbolCode>();
    for (const symbol of whaleSnapshot.summaries.keys()) seen.add(symbol);
    for (const ev of whaleSnapshot.events) seen.add(ev.symbol);
    return [...seen];
  }, [isWhale, whaleSnapshot.summaries, whaleSnapshot.events]);

  const shownRankingRows = useMemo(
    () => (feed.page?.rows ?? []).slice(0, RANK_LIST_LIMIT),
    [feed.page?.rows],
  );

  const whaleInfos = useSymbolInfos(whaleSymbolCodes);
  const whaleNames = useMemo(() => new Map(whaleInfos.map((info) => [info.code, info.name] as const)), [whaleInfos]);

  const shownWhaleRows = useMemo(
    () =>
      isWhale
        ? buildWhaleRankingRows(
            whaleSnapshot.events,
            whaleSnapshot.summaries,
            (code) => whaleNames.get(code) ?? code,
          ).slice(0, RANK_LIST_LIMIT)
        : [],
    [isWhale, whaleSnapshot.events, whaleSnapshot.summaries, whaleNames],
  );

  const quoteCodes = useMemo(
    () =>
      isWhale
        ? selectRankQuoteCodes(shownWhaleRows, RANK_LIST_LIMIT)
        : selectRankQuoteCodes(shownRankingRows, RANK_LIST_LIMIT),
    [isWhale, shownWhaleRows, shownRankingRows],
  );

  const leaseActive = liveActive && connected;
  useRankQuoteLease(leaseActive, quoteCodes);

  const handleRankingRowClick = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(RANK_UNLISTED_TEXT);
        return;
      }
      const listSymbols = shownRankingRows
        .filter((item) => item.listed)
        .map((item) => item.code);
      const live = liveTradedQuoteOf(quoteBook.get(row.code));
      onOpenStock(row.code, {
        context: {
          listSymbols,
          previewName: row.name,
          previewPrice: live?.price ?? row.price ?? undefined,
          previewChangeRate: live?.changeRate ?? row.changeRate ?? undefined,
        },
      });
    },
    [shownRankingRows, onOpenStock],
  );

  const handleWhaleRowClick = useCallback(
    (row: RankWhaleRow) => {
      const listSymbols = shownWhaleRows.map((item) => item.code);
      const live = liveTradedQuoteOf(quoteBook.get(row.code));
      onOpenStock(row.code, {
        context: {
          listSymbols,
          previewName: row.name,
          previewPrice: live?.price ?? row.price ?? undefined,
          previewChangeRate: live?.changeRate,
        },
      });
    },
    [shownWhaleRows, onOpenStock],
  );

  const tableRows = useMemo<readonly RankTableRow[]>(
    () =>
      activeSlice === "whale"
        ? shownWhaleRows.map((row) => ({
            rank: row.rank,
            code: row.code,
            name: row.name,
            saved: { price: row.price },
            figureOf: () => whaleFigureOf(row),
            amountOf: () => row.netWon,
            open: () => handleWhaleRowClick(row),
          }))
        : shownRankingRows.map((row) => ({
            rank: row.rank,
            code: row.code,
            name: row.name,
            saved: row,
            figureOf: (quote) => rankFigureOf(activeSlice, row, quote),
            amountOf: (quote) => rankAmountOf(activeSlice, row, quote),
            open: () => handleRankingRowClick(row),
          })),
    [activeSlice, shownWhaleRows, shownRankingRows, handleWhaleRowClick, handleRankingRowClick],
  );

  const renderedRowCount = isWhale ? shownWhaleRows.length : shownRankingRows.length;
  const hasRows = renderedRowCount > 0;
  const freshnessText = !hasRows
    ? null
    : formatRankingFreshness(
        isWhale ? (shownWhaleRows[0]?.lastAt ?? null) : (feed.page?.fetchedAt ?? null),
        nowSeconds,
      );

  const activeMarket = marketForRankSlice(activeSlice, market);

  const renderBody = () => {
    if (!connected) {
      return (
        <EmptyState kind="none" title="연결 안 됨">
          시세에 연결되면 순위를 불러옵니다.
        </EmptyState>
      );
    }

    if (isWhale) {
      if (!whaleSnapshot.initialized && whaleSnapshot.events.length === 0) {
        return <EmptyState kind="waiting" title="고래 체결을 기다리는 중입니다" />;
      }
      if (whaleSnapshot.availability !== "ready" && shownWhaleRows.length === 0) {
        return <EmptyState kind="none" title="실시간 아님" />;
      }
      if (shownWhaleRows.length === 0) {
        return <EmptyState kind="none" title="고래 체결이 없습니다" />;
      }
      return <RankTable key={activeSlice} slice={activeSlice} rows={tableRows} />;
    }

    if (!kindOn) {
      return <EmptyState kind="none" title="이 순위는 볼 수 없습니다" />;
    }

    if (feed.page === null && feed.notPrepared) {
      return <EmptyState kind="none" title={RANK_NOT_PREPARED_TEXT} />;
    }

    if (feed.page === null && feed.error !== null) {
      return <ErrorState message="순위를 받지 못했습니다" retry={feed.retry} />;
    }

    if (feed.page === null) {
      return <Skeleton label="순위를 불러오는 중" shape="row" rows={8} />;
    }

    if (shownRankingRows.length === 0) {
      return <EmptyState kind="none" title="순위가 비어 있습니다" />;
    }

    return <RankTable key={activeSlice} slice={activeSlice} rows={tableRows} />;
  };

  return (
    <div
      className="phone-shell-screen phone-rank"
      data-phone-screen="rank"
      data-rank-slice={activeSlice}
      data-rank-rendered-rows={renderedRowCount}
      data-rank-quote-leases={leaseActive ? quoteCodes.length : 0}
    >
      <PhoneHeaderPortal
        owner="rank"
        active={active}
        statusSlot={
          freshnessText !== null ? (
            <span className="phone-rank-status" data-testid="rank-freshness">
              <span className="phone-rank-dot" aria-hidden="true" />
              <span>{freshnessText}</span>
            </span>
          ) : null
        }
        actions={
          !isWhale ? (
            <RankFilterControl
              slice={activeSlice}
              market={activeMarket}
              programDirection={programDirection}
              onMarketChange={setMarket}
              onProgramDirectionChange={setProgramDirection}
            />
          ) : null
        }
      />

      <div ref={scrollRef} className="phone-shell-scroll phone-rank-scroll">
        {!isWhale && feed.page !== null && feed.failure !== null && (
          <div role="status" className="phone-rank-notice">
            실시간 아님 · 갱신하지 못했습니다
          </div>
        )}
        <div className="phone-rank-list">{renderBody()}</div>
      </div>
    </div>
  );
}
