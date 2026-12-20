import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Market } from "../../api/generated/Market";
import type { NetDirection } from "../../api/generated/NetDirection";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingMarket } from "../../api/generated/RankingMarket";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { liveQuoteOf } from "../../stores/quoteBook";
import { quoteBook, whaleBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import {
  type PhoneStockContext,
  usePhoneLive,
  usePhoneShellStore,
} from "../phone-shell";
import {
  EmptyState,
  PhoneTable,
  type PhoneTableColumn,
  type PhoneTableSort,
  RateBadge,
  Segmented,
  type SegmentedOption,
} from "../phone-ui";
import { columnsFor } from "../ranking/rankingColumns";
import { type Cell, formatEok, signedEok } from "../ranking/rankingFormat";
import { useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
import {
  buildExploreRanking,
  buildWhaleRankingRows,
  EXPLORE_EXPANDED_LIMIT,
  EXPLORE_NOT_PREPARED_TEXT,
  EXPLORE_PREVIEW_LIMIT,
  EXPLORE_RANKING_SLICES,
  EXPLORE_UNLISTED_TEXT,
  type ExploreRankingSliceId,
  type ExploreWhaleRow,
  formatRankingFreshness,
  marketForSlice,
  selectPreviewQuoteCodes,
  sortRankingRows,
  sortWhaleRankingRows,
} from "./exploreModel";
import "./explore.css";

const SLICE_OPTIONS: readonly SegmentedOption<ExploreRankingSliceId>[] = EXPLORE_RANKING_SLICES.map((slice) => ({
  value: slice.id,
  label: slice.label,
}));

const MARKET_CHOICES_ALL: readonly { readonly value: RankingMarket; readonly label: string }[] = [
  { value: "all", label: "전체" },
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const MARKET_CHOICES_TWO: readonly { readonly value: Market; readonly label: string }[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const PROGRAM_DIRECTION_CHOICES: readonly { readonly value: NetDirection; readonly label: string }[] = [
  { value: "netBuy", label: "순매수" },
  { value: "netSell", label: "순매도" },
];

const NOOP_SUBSCRIBE = () => () => {};
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);

function toneClassOf(tone: Cell["tone"]): string {
  switch (tone) {
    case "up":
      return "phone-explore-cell-up";
    case "down":
      return "phone-explore-cell-down";
    case "flat":
      return "phone-explore-cell-flat";
    case "plain":
      return "phone-explore-cell-plain";
  }
}

function useExploreQuoteLease(active: boolean, codes: readonly SymbolCode[]): void {
  useEffect(() => {
    if (!active || codes.length === 0) return;
    return quoteBook.lease(codes);
  }, [active, codes]);
}

function LiveRankingPrice({ code, fallbackPrice }: { readonly code: SymbolCode; readonly fallbackPrice: number | null }) {
  const watchQuote = useSyncExternalStore(
    useCallback((listener) => quoteBook.subscribe(code, listener), [code]),
    () => quoteBook.get(code),
    () => quoteBook.get(code),
  );
  const live = liveQuoteOf(watchQuote);
  const price = live?.price ?? fallbackPrice;
  return (
    <span className="phone-explore-cell-price">
      {price === null ? "—" : formatPrice(price, false)}
    </span>
  );
}

function LiveRankingRate({ code, fallbackRate }: { readonly code: SymbolCode; readonly fallbackRate: number | null }) {
  const watchQuote = useSyncExternalStore(
    useCallback((listener) => quoteBook.subscribe(code, listener), [code]),
    () => quoteBook.get(code),
    () => quoteBook.get(code),
  );
  const live = liveQuoteOf(watchQuote);
  const rate = live?.changeRate ?? fallbackRate;
  if (rate === null) return <span className="phone-explore-cell-flat">—</span>;
  return <RateBadge direction={direction(rate)}>{formatPercent(rate)}</RateBadge>;
}

export interface ExploreRankingCardProps {
  readonly slice: ExploreRankingSliceId;
  readonly onSliceChange: (next: ExploreRankingSliceId) => void;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly previewLimit?: number;
  readonly leaseLiveQuotes?: boolean;
  readonly showControls?: boolean;
  readonly moreAction?: { readonly label: string; readonly onClick: () => void };
  readonly cardId?: string | null;
  readonly homeCard?: string;
}

export function ExploreRankingCard({
  slice,
  onSliceChange,
  expanded,
  onToggleExpanded,
  onOpenStock,
  previewLimit = EXPLORE_PREVIEW_LIMIT,
  leaseLiveQuotes = true,
  showControls = true,
  moreAction,
  cardId = "phone-explore-ranking",
  homeCard,
}: ExploreRankingCardProps) {
  const { live: liveActive, resumeCount } = usePhoneLive();
  const density = usePhoneShellStore((state) => state.density);
  const venue = useUiStore((state) => state.prefs.venue);
  const link = useFeedLink();
  const source = useMarketSource();
  const connected = link === null || link.state === "connected";
  const nowSeconds = useServerTime();

  const [market, setMarket] = useState<RankingMarket>("all");
  const [programDirection, setProgramDirection] = useState<NetDirection>("netBuy");
  const [sort, setSort] = useState<PhoneTableSort<string> | null>(null);
  const prevResumeRef = useRef(resumeCount);

  const isWhale = slice === "whale";

  const ranking = useMemo<Ranking>(() => {
    const targetSlice = isWhale ? "tradeAmount" : slice;
    const base = buildExploreRanking(targetSlice, venue, market);
    if (base.kind === "program") {
      return { ...base, direction: programDirection };
    }
    return base;
  }, [isWhale, slice, venue, market, programDirection]);

  const kindOn = isWhale ? true : rankingKindOn(source, ranking.kind);
  const feedEnabled = !isWhale && connected && kindOn;
  const resetSort = useCallback(() => setSort(null), []);
  const feed = useRankingFeed(ranking, feedEnabled, liveActive, resetSort, !liveActive);
  const retryFeed = feed.retry;
  const feedStateRef = useRef({ page: feed.page, error: feed.error, notPrepared: feed.notPrepared });
  feedStateRef.current = { page: feed.page, error: feed.error, notPrepared: feed.notPrepared };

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

  const whaleInfos = useSymbolInfos(whaleSymbolCodes);
  const whaleNameMap = useMemo(() => {
    const map = new Map<SymbolCode, string>();
    for (const info of whaleInfos) {
      map.set(info.code, info.name);
    }
    return map;
  }, [whaleInfos]);

  const rawWhaleRows = useMemo(
    () => (isWhale ? buildWhaleRankingRows(whaleSnapshot.events, whaleSnapshot.summaries, (code) => whaleNameMap.get(code) ?? code) : []),
    [isWhale, whaleSnapshot.events, whaleSnapshot.summaries, whaleNameMap],
  );

  const visibleLimit = expanded ? EXPLORE_EXPANDED_LIMIT : previewLimit;

  const sortedRankingRows = useMemo(
    () => sortRankingRows(feed.page?.rows ?? [], sort),
    [feed.page?.rows, sort],
  );
  const shownRankingRows = useMemo(
    () => sortedRankingRows.slice(0, visibleLimit),
    [sortedRankingRows, visibleLimit],
  );

  const sortedWhaleRows = useMemo(
    () => sortWhaleRankingRows(rawWhaleRows, sort),
    [rawWhaleRows, sort],
  );
  const shownWhaleRows = useMemo(
    () => sortedWhaleRows.slice(0, visibleLimit),
    [sortedWhaleRows, visibleLimit],
  );

  const quoteCodes = useMemo(
    () => (isWhale
      ? selectPreviewQuoteCodes(shownWhaleRows, visibleLimit)
      : selectPreviewQuoteCodes(shownRankingRows, visibleLimit)),
    [isWhale, shownWhaleRows, shownRankingRows, visibleLimit],
  );

  useExploreQuoteLease(leaseLiveQuotes && liveActive && connected, quoteCodes);

  const rankingColumns = useMemo<readonly [PhoneTableColumn<RankingRow, string>, ...PhoneTableColumn<RankingRow, string>[]]>(() => {
    const baseCols = columnsFor(ranking);
    const nameColumn: PhoneTableColumn<RankingRow, string> = {
      key: "name",
      label: "종목",
      align: "left",
      sortable: true,
      defaultSort: "asc",
      render: (row) => (
        <span className="phone-explore-rank-cell">
          <i className="phone-explore-rank-num num">{row.rank}</i>
          <b data-symbol-name className="phone-explore-rank-name">{row.name}</b>
        </span>
      ),
    };
    const metricColumns: PhoneTableColumn<RankingRow, string>[] = baseCols.map((col) => {
      if (col.key === "price") {
        return {
          key: col.key,
          label: col.label,
          align: "right",
          numeric: true,
          sortable: true,
          render: (row) => <LiveRankingPrice code={row.code} fallbackPrice={row.price} />,
        };
      }
      if (col.key === "changeRate") {
        return {
          key: col.key,
          label: col.label,
          align: "right",
          numeric: true,
          sortable: true,
          render: (row) => <LiveRankingRate code={row.code} fallbackRate={row.changeRate} />,
        };
      }
      return {
        key: col.key,
        label: col.label,
        align: "right",
        numeric: true,
        sortable: true,
        render: (row) => {
          const cell = col.cell(row);
          return <span className={toneClassOf(cell.tone)}>{cell.text}</span>;
        },
      };
    });
    return [nameColumn, ...metricColumns];
  }, [ranking]);

  const whaleColumns = useMemo<readonly [PhoneTableColumn<ExploreWhaleRow, string>, ...PhoneTableColumn<ExploreWhaleRow, string>[]]>(
    () => [
      {
        key: "name",
        label: "종목",
        align: "left",
        sortable: true,
        defaultSort: "asc",
        render: (row) => (
          <span className="phone-explore-rank-cell">
            <i className="phone-explore-rank-num num">{row.rank}</i>
            <b data-symbol-name className="phone-explore-rank-name">{row.name}</b>
          </span>
        ),
      },
      {
        key: "price",
        label: "현재가",
        align: "right",
        numeric: true,
        sortable: true,
        render: (row) => <LiveRankingPrice code={row.code} fallbackPrice={row.price} />,
      },
      {
        key: "netWon",
        label: "고래 순매수",
        align: "right",
        numeric: true,
        sortable: true,
        render: (row) => {
          const dir = direction(row.netWon);
          return <span className={toneClassOf(dir)}>{signedEok(row.netWon)}</span>;
        },
      },
      {
        key: "totalWon",
        label: "총대금",
        align: "right",
        numeric: true,
        sortable: true,
        render: (row) => <span className="phone-explore-cell-plain">{formatEok(row.totalWon)}</span>,
      },
      {
        key: "buyPct",
        label: "매수비율",
        align: "right",
        numeric: true,
        sortable: true,
        render: (row) => <span className="phone-explore-cell-plain">{row.buyPct}%</span>,
      },
      {
        key: "totalCount",
        label: "건수",
        align: "right",
        numeric: true,
        sortable: true,
        render: (row) => <span className="phone-explore-cell-plain">{row.totalCount.toLocaleString("ko-KR")}건</span>,
      },
    ],
    [],
  );

  const handleRankingRowClick = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(EXPLORE_UNLISTED_TEXT);
        return;
      }
      const listSymbols = shownRankingRows.filter((item) => item.listed).map((item) => item.code);
      const live = liveQuoteOf(quoteBook.get(row.code));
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
    (row: ExploreWhaleRow) => {
      const listSymbols = shownWhaleRows.map((item) => item.code);
      const live = liveQuoteOf(quoteBook.get(row.code));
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

  const hasRows = isWhale ? shownWhaleRows.length > 0 : shownRankingRows.length > 0;
  const totalRows = isWhale ? sortedWhaleRows.length : sortedRankingRows.length;
  const freshness = isWhale
    ? hasRows
      ? formatRankingFreshness(shownWhaleRows[0]?.lastAt ?? null, nowSeconds)
      : null
    : hasRows
      ? formatRankingFreshness(feed.page?.fetchedAt ?? null, nowSeconds)
      : null;

  const metaText = !hasRows
    ? null
    : isWhale
      ? freshness
        ? `실시간 · ${freshness}`
        : "실시간"
      : freshness
        ? `10초마다 · ${freshness}`
        : "10초마다";

  const marketChoices = slice === "program" ? MARKET_CHOICES_TWO : MARKET_CHOICES_ALL;
  const activeMarket = marketForSlice(slice, market);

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
      return (
        <PhoneTable
          columns={whaleColumns}
          rows={shownWhaleRows}
          getRowKey={(row) => row.code}
          density={density}
          sort={sort}
          onSortChange={setSort}
          onRowClick={handleWhaleRowClick}
          emptyTitle="고래 체결이 없습니다"
          ariaLabel="고래 순위"
        />
      );
    }

    if (!kindOn) {
      return <EmptyState kind="none" title="이 순위는 볼 수 없습니다" />;
    }

    if (feed.page === null && feed.notPrepared) {
      return <EmptyState kind="none" title={EXPLORE_NOT_PREPARED_TEXT} />;
    }

    const rankingError = feed.page === null && feed.error !== null ? "순위를 받지 못했습니다" : null;
    const rankingLoading = feed.page === null && feed.error === null && !feed.notPrepared;

    return (
      <PhoneTable
        columns={rankingColumns}
        rows={shownRankingRows}
        getRowKey={(row) => `${row.rank}-${row.code}`}
        density={density}
        sort={sort}
        onSortChange={setSort}
        onRowClick={handleRankingRowClick}
        loading={rankingLoading}
        error={rankingError}
        onRetry={feed.retry}
        emptyTitle="순위가 비어 있습니다"
        ariaLabel="순위 미리보기"
      />
    );
  };

  return (
    <section
      id={cardId ?? undefined}
      aria-label="순위"
      data-home-card={homeCard}
      data-explore-ranking-slice={slice}
      data-explore-rendered-rows={isWhale ? shownWhaleRows.length : shownRankingRows.length}
      data-explore-quote-leases={leaseLiveQuotes && liveActive && connected ? quoteCodes.length : 0}
      className="phone-explore-card"
    >
      <div className="phone-explore-card-head">
        <h2 className="phone-explore-card-title">순위</h2>
        <span className="phone-explore-card-meta" data-testid="explore-ranking-age">
          {metaText ?? ""}
        </span>
        {moreAction ? (
          <button
            type="button"
            className={homeCard ? "ph-card-action" : "phone-explore-card-action"}
            onClick={moreAction.onClick}
          >
            {moreAction.label}
          </button>
        ) : (
          totalRows > previewLimit && (
            <button
              type="button"
              className={homeCard ? "ph-card-action" : "phone-explore-card-action"}
              onClick={onToggleExpanded}
            >
              {expanded ? "접기" : "전체"}
            </button>
          )
        )}
      </div>

      {showControls && (
        <div className="phone-explore-seg-scroll" data-swipe-ignore="true">
          <Segmented
            label="순위 종류"
            options={SLICE_OPTIONS}
            value={slice}
            onChange={(next) => {
              setSort(null);
              onSliceChange(next);
            }}
            className="phone-explore-seg"
          />
        </div>
      )}

      {showControls && !isWhale && (
        <div className="phone-explore-filters" data-swipe-ignore="true" role="group" aria-label="순위 조건">
          {marketChoices.map((choice) => (
            <button
              key={choice.value}
              type="button"
              className="phone-explore-filter-btn"
              aria-pressed={activeMarket === choice.value}
              onClick={() => setMarket(choice.value)}
            >
              {choice.label}
            </button>
          ))}
          {slice === "program" &&
            PROGRAM_DIRECTION_CHOICES.map((choice) => (
              <button
                key={choice.value}
                type="button"
                className="phone-explore-filter-btn"
                aria-pressed={programDirection === choice.value}
                onClick={() => setProgramDirection(choice.value)}
              >
                {choice.label}
              </button>
            ))}
        </div>
      )}

      {!isWhale && feed.page !== null && feed.failure !== null && (
        <div role="status" className="phone-explore-notice">
          실시간 아님 · 갱신하지 못했습니다
        </div>
      )}

      {renderBody()}

      {showControls && hasRows && (
        <p className="phone-explore-table-hint">
          표를 옆으로 밀어 모든 열을 볼 수 있습니다
        </p>
      )}
    </section>
  );
}
