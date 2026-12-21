import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import { useSymbolInfosQuery } from "../../api/queries";
import { fetchQuotes } from "../../api/userData";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import {
  buildRankQuery,
  formatRankingFreshness,
  formatRankRowSubtext,
  RANK_NOT_PREPARED_TEXT,
  RANK_UNLISTED_TEXT,
} from "../phone-rank/rankModel";
import { type PhoneStockContext, usePhoneLive } from "../phone-shell";
import {
  EmptyState,
  ErrorState,
  PhoneStockRow,
  Segmented,
  type SegmentedOption,
  Skeleton,
} from "../phone-ui";
import { useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
import type { HomeRankingSliceId } from "./types";

const HOME_RANKING_PREVIEW_LIMIT = 5;
const RANK_QUOTES_STALE_MS = 30_000;
const NOOP = () => {};

const HOME_RANK_OPTIONS: readonly SegmentedOption<HomeRankingSliceId>[] = [
  { value: "tradeAmount", label: "거래대금" },
  { value: "gainers", label: "상승" },
  { value: "losers", label: "하락" },
];

export interface HomeRankingPreviewProps {
  readonly active: boolean;
  readonly liveActive: boolean;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onOpenRank: () => void;
}

export function HomeRankingPreview({
  active,
  liveActive,
  onOpenStock,
  onOpenRank,
}: HomeRankingPreviewProps) {
  const { resumeCount } = usePhoneLive();
  const venue = useUiStore((state) => state.prefs.venue);
  const link = useFeedLink();
  const source = useMarketSource();
  const connected = link === null || link.state === "connected";
  const nowSeconds = useServerTime();

  const [slice, setSlice] = useState<HomeRankingSliceId>("tradeAmount");
  const prevResumeRef = useRef(resumeCount);

  const ranking = useMemo<Ranking>(
    () => buildRankQuery(slice, venue, "all"),
    [slice, venue],
  );

  const kindOn = rankingKindOn(source, ranking.kind);
  const feedEnabled = connected && kindOn;
  const liveGate = active && liveActive;
  const feed = useRankingFeed(ranking, feedEnabled, liveGate, NOOP, !liveGate);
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
    if (!liveGate) return;
    if (resumeCount === prevResumeRef.current) return;
    prevResumeRef.current = resumeCount;
    if (!feedEnabled) return;
    const { page, error, notPrepared } = feedStateRef.current;
    if (page !== null || (error !== null && !notPrepared)) {
      retryFeed();
    }
  }, [resumeCount, feedEnabled, liveGate, retryFeed]);

  const rows = useMemo(
    () => (feed.page?.rows ?? []).slice(0, HOME_RANKING_PREVIEW_LIMIT),
    [feed.page?.rows],
  );

  const codes = useMemo<readonly SymbolCode[]>(
    () => rows.filter((row) => row.listed).map((row) => row.code),
    [rows],
  );
  const codesKey = codes.join(",");

  const quotesQuery = useQuery({
    queryKey: ["phone-home", "rank-quotes", venue, codesKey] as const,
    queryFn: ({ signal }) => fetchQuotes(codes, venue, signal),
    enabled: liveGate && connected && codes.length > 0,
    placeholderData: keepPreviousData,
    staleTime: RANK_QUOTES_STALE_MS,
  });

  const symbolInfosQuery = useSymbolInfosQuery(codes, {
    enabled: liveGate && codes.length > 0,
  });

  const quoteMap = useMemo(() => {
    const map = new Map<SymbolCode, Quote>();
    for (const quote of quotesQuery.data ?? []) {
      map.set(quote.symbol, quote);
    }
    return map;
  }, [quotesQuery.data]);

  const kindMap = useMemo(() => {
    const map = new Map<SymbolCode, SymbolKind>();
    for (const info of symbolInfosQuery.data) {
      map.set(info.code, info.kind);
    }
    return map;
  }, [symbolInfosQuery.data]);

  const handleRowClick = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(RANK_UNLISTED_TEXT);
        return;
      }
      const quote = quoteMap.get(row.code);
      onOpenStock(row.code, {
        context: {
          listSymbols: codes,
          previewName: row.name,
          previewPrice: quote?.price ?? row.price ?? undefined,
          previewChangeRate: quote?.changeRate ?? row.changeRate ?? undefined,
        },
      });
    },
    [quoteMap, codes, onOpenStock],
  );

  const hasRows = rows.length > 0;
  const freshnessText = hasRows
    ? formatRankingFreshness(feed.page?.fetchedAt ?? null, nowSeconds)
    : null;

  const renderBody = () => {
    if (!connected) {
      return (
        <EmptyState kind="none" title="연결 안 됨">
          시세에 연결되면 순위를 불러옵니다.
        </EmptyState>
      );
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
      return (
        <Skeleton
          label="순위를 불러오는 중"
          shape="row"
          rows={HOME_RANKING_PREVIEW_LIMIT}
        />
      );
    }

    if (rows.length === 0) {
      return <EmptyState kind="none" title="순위가 비어 있습니다" />;
    }

    return (
      <div className="ph-row-list">
        {rows.map((row) => {
          const quote = quoteMap.get(row.code) ?? null;
          return (
            <PhoneStockRow
              key={`${row.rank}-${row.code}`}
              rank={row.rank}
              code={row.code}
              name={row.name}
              kind={kindMap.get(row.code)}
              subText={formatRankRowSubtext(slice, row, quote)}
              quote={quote}
              price={quote?.price ?? row.price}
              changeRate={quote?.changeRate ?? row.changeRate}
              data-home-rank-symbol={row.code}
              onClick={() => handleRowClick(row)}
            />
          );
        })}
      </div>
    );
  };

  return (
    <section
      className="ph-sec"
      aria-label="순위"
      data-home-card="ranking"
      data-home-ranking-slice={slice}
    >
      <div className="ph-sec-header">
        <div className="ph-sec-header-main">
          <h2 className="ph-sec-title">순위</h2>
          {freshnessText !== null && (
            <span className="ph-sec-sub" data-testid="home-ranking-age">
              {freshnessText}
            </span>
          )}
        </div>
        <button
          type="button"
          className="ph-sec-action"
          onClick={onOpenRank}
        >
          모두 보기 ›
        </button>
      </div>

      <Segmented<HomeRankingSliceId>
        label="홈 순위 종류"
        variant="plain"
        options={HOME_RANK_OPTIONS}
        value={slice}
        onChange={setSlice}
        className="ph-rank-seg"
      />

      {feed.page !== null && feed.failure !== null && (
        <div role="status" className="ph-stale-notice">
          실시간 아님 · 갱신하지 못했습니다
        </div>
      )}

      {renderBody()}
    </section>
  );
}
