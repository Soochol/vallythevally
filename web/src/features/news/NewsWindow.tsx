import { WindowHeadOr, WindowHeadState } from "../workspace/windowHeadSlot";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fetchBarsPage } from "../../api/bars";
import { fetchNewsArticle, fetchNewsList } from "../../api/directNews";
import type { KstDate } from "../../api/generated/KstDate";
import type { NewsItem } from "../../api/generated/NewsItem";
import type { NewsScope } from "../../api/generated/NewsScope";
import { useSymbolInfo } from "../../api/queries";
import { withReadRetry } from "../../api/retry";
import { kstDateOf } from "../../chart/barJump";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { useGroupDateStore } from "../../stores/groupDate";
import { useLayoutStore } from "../../stores/layout";
import { UnlinkedEmptyState, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { JumpCalendar } from "../workspace/JumpCalendar";
import { useLiveGate } from "../workspace/windowVisibility";
import {
  computeDailyReturns,
  daySpanBetween,
  filterNewsByTitle,
  formatNewsDateLabel,
  formatNewsShortDate,
  groupNewsByDate,
  isWeekendKstDate,
  mergeNewsItems,
  nextDayUnixSec,
  previousCloses,
} from "./newsModel";
import { type ArticleReader, type BodyEntry, NewsDay } from "./NewsDay";
import { isAboutSymbol, singleStories, storiesOfDay } from "./newsStories";
import { sanitizeNewsHtml } from "./sanitizeNewsHtml";
import "./news.css";
import { particle } from "../../lib/josa";

const POLL_INTERVAL_MS = 30_000;
const FILLED_STORIES = 6;
const CROWDED_ITEMS = 20;
const MAX_FILL_PAGES = 2;
const NO_RATES: ReadonlyMap<KstDate, number> = new Map();

const SCOPE_OPTIONS: readonly SegmentedOption<NewsScope>[] = [
  { value: "symbol", label: "종목" },
  { value: "related", label: "관련" },
  { value: "all", label: "전체" },
];

type ListStatus = "idle" | "loading" | "ready" | "error";

interface DailyReturnsState {
  readonly returns: ReadonlyMap<KstDate, number>;
  readonly previousCloses: ReadonlyMap<KstDate, number>;
  readonly loaded: boolean;
  readonly earliestDate: KstDate | null;
  readonly latestDate: KstDate | null;
}

const INITIAL_RETURNS_STATE: DailyReturnsState = {
  returns: NO_RATES,
  previousCloses: NO_RATES,
  loaded: false,
  earliestDate: null,
  latestDate: null,
};

const currentKstDate = (): KstDate => kstDateOf(Math.floor(Date.now() / 1000));

export function NewsWindow({ id }: { readonly id: WindowId }) {
  const collapsed = useSymbolRowCollapsed(id);
  const scope = useLayoutStore<NewsScope>((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return (win?.kind === "news" ? win.scope : undefined) ?? "symbol";
  });
  const graph = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "news" && win.graph === true;
  });
  const bySymbol = scope !== "all";
  const link = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const code = useLinkedSymbol(id);

  const isStock = code !== null && !isIndexCode(code);
  const canFetch = scope === "all" || isStock;
  const symbolInfo = useSymbolInfo(bySymbol && isStock ? code : null);
  const symbolLabel = symbolInfo.data?.name ?? code ?? "";

  const [selectedDate, setSelectedDate] = useState<KstDate | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [items, setItems] = useState<readonly NewsItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listStatus, setListStatus] = useState<ListStatus>("idle");
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [dailyReturns, setDailyReturns] = useState<DailyReturnsState>(INITIAL_RETURNS_STATE);
  const [, setBodyVersion] = useState(0);

  const requestSeqRef = useRef(0);
  const fillPagesRef = useRef(0);
  const listDateRef = useRef<KstDate | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const bodyAbortRef = useRef<AbortController | null>(null);
  const bodyLoadingIdRef = useRef<string | null>(null);
  const bodyCacheRef = useRef<Map<string, BodyEntry>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);
  const dateAnchorRef = useRef<HTMLSpanElement>(null);
  const scrollAnchorRef = useRef<{ readonly scrollTop: number; readonly scrollHeight: number } | null>(null);
  const fetchedBarsRef = useRef<{ readonly code: string; readonly minDate: KstDate; readonly maxDate: KstDate } | null>(null);

  const groupDate = useGroupDateStore((s) => (link !== null ? s.dates[link] : undefined));
  const prevLinkRef = useRef(link);
  const lastSeenSeqRef = useRef(groupDate?.seq ?? 0);

  const scrollTop = useCallback(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const setScope = useCallback(
    (next: NewsScope) => {
      useLayoutStore.getState().setNewsScope(id, next);
    },
    [id],
  );

  const abortBodyFetch = useCallback(() => {
    bodyAbortRef.current?.abort();
    bodyAbortRef.current = null;
    const loadingId = bodyLoadingIdRef.current;
    bodyLoadingIdRef.current = null;
    if (loadingId !== null && bodyCacheRef.current.get(loadingId)?.status === "loading") {
      bodyCacheRef.current.delete(loadingId);
    }
  }, []);

  const handleSelectDate = useCallback(
    (date: KstDate) => {
      setSelectedDate(date === currentKstDate() ? null : date);
      setCalendarOpen(false);
      scrollTop();
    },
    [scrollTop],
  );

  const handleReturnToday = useCallback(() => {
    setSelectedDate(null);
    setCalendarOpen(false);
    scrollTop();
  }, [scrollTop]);

  useEffect(() => {
    if (prevLinkRef.current !== link) {
      prevLinkRef.current = link;
      lastSeenSeqRef.current = link !== null ? (useGroupDateStore.getState().dates[link]?.seq ?? 0) : 0;
      return;
    }
    if (!groupDate || groupDate.seq <= lastSeenSeqRef.current) return;
    lastSeenSeqRef.current = groupDate.seq;
    handleSelectDate(groupDate.date);
  }, [groupDate, link, handleSelectDate]);

  useEffect(() => {
    const seq = ++requestSeqRef.current;
    loadMoreAbortRef.current?.abort();
    loadMoreAbortRef.current = null;
    abortBodyFetch();
    listDateRef.current = null;
    scrollAnchorRef.current = null;
    setItems([]);
    setNextCursor(null);
    setExpandedId(null);
    setLoadingMore(false);
    setLoadMoreError(false);
    fillPagesRef.current = 0;

    if (!canFetch) {
      setListStatus("idle");
      return;
    }

    setListStatus("loading");
    const controller = new AbortController();
    const date = selectedDate ?? currentKstDate();
    listDateRef.current = date;
    const symbol = bySymbol ? code : null;

    void fetchNewsList({ date, symbol, cursor: null }, controller.signal).then((result) => {
      if (controller.signal.aborted || requestSeqRef.current !== seq) return;
      if (result.ok) {
        setItems(mergeNewsItems(result.data.items, []));
        setNextCursor(result.data.nextCursor);
        setListStatus("ready");
      } else if (!result.cancelled) {
        setListStatus("error");
      }
    });

    return () => {
      controller.abort();
    };
  }, [canFetch, bySymbol, code, selectedDate, reloadToken, abortBodyFetch]);

  useEffect(() => {
    fetchedBarsRef.current = null;
    setDailyReturns(INITIAL_RETURNS_STATE);
  }, [code]);

  const dateBounds = useMemo(() => {
    let minDate: KstDate | null = selectedDate;
    let maxDate: KstDate | null = selectedDate;
    for (const item of items) {
      if (minDate === null || item.date < minDate) minDate = item.date;
      if (maxDate === null || item.date > maxDate) maxDate = item.date;
    }
    return minDate !== null && maxDate !== null ? { minDate, maxDate } : null;
  }, [items, selectedDate]);

  useEffect(() => {
    if (!bySymbol || !isStock || code === null || dateBounds === null) return;
    const prev = fetchedBarsRef.current;
    if (prev && prev.code === code && prev.minDate <= dateBounds.minDate && prev.maxDate >= dateBounds.maxDate) {
      return;
    }
    const controller = new AbortController();
    const targetCode = code;
    const { minDate, maxDate } = dateBounds;
    const limit = Math.min(200, Math.max(40, daySpanBetween(minDate, maxDate) + 15));
    const before = maxDate < currentKstDate() ? nextDayUnixSec(maxDate) : undefined;

    void withReadRetry(
      (s) =>
        fetchBarsPage(
          { symbol: targetCode, venue: "combined", period: "D", ...(before !== undefined ? { before } : {}), limit },
          s,
        ),
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        const lastConfirmed = page.bars.at(-1);
        const allBars =
          page.current !== null && (!lastConfirmed || page.current.t > lastConfirmed.t)
            ? [...page.bars, page.current]
            : page.bars;
        const lastBar = allBars.at(-1);
        fetchedBarsRef.current = { code: targetCode, minDate, maxDate };
        setDailyReturns({
          returns: computeDailyReturns(allBars),
          previousCloses: previousCloses(allBars),
          loaded: true,
          earliestDate: allBars.length > 0 ? kstDateOf(allBars[0]!.t) : null,
          latestDate: lastBar ? kstDateOf(lastBar.t) : null,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          fetchedBarsRef.current = { code: targetCode, minDate, maxDate };
        }
      });

    return () => {
      controller.abort();
    };
  }, [bySymbol, isStock, code, dateBounds]);

  const live = useLiveGate(canFetch && selectedDate === null && listStatus === "ready");

  useEffect(() => {
    if (!live) return;
    let pollAbort: AbortController | null = null;
    const timer = window.setInterval(() => {
      pollAbort?.abort();
      const controller = new AbortController();
      pollAbort = controller;
      const seq = requestSeqRef.current;
      const symbol = bySymbol ? code : null;
      void fetchNewsList({ date: currentKstDate(), symbol, cursor: null }, controller.signal).then((result) => {
        if (controller.signal.aborted || requestSeqRef.current !== seq || !result.ok) return;
        setItems((prev) => {
          const existing = new Set(prev.map((item) => item.id));
          if (!result.data.items.some((item) => !existing.has(item.id))) return prev;
          const el = scrollRef.current;
          if (el && el.scrollTop > 0) {
            scrollAnchorRef.current = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
          }
          return mergeNewsItems(result.data.items, prev);
        });
      });
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      pollAbort?.abort();
    };
  }, [live, bySymbol, code]);

  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el) return;
    scrollAnchorRef.current = null;
    el.scrollTop = anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
  }, [items]);

  useEffect(
    () => () => {
      loadMoreAbortRef.current?.abort();
      abortBodyFetch();
    },
    [abortBodyFetch],
  );

  const loadArticle = useCallback(
    (item: NewsItem) => {
      abortBodyFetch();
      const controller = new AbortController();
      bodyAbortRef.current = controller;
      bodyLoadingIdRef.current = item.id;
      bodyCacheRef.current.set(item.id, { status: "loading" });
      setBodyVersion((v) => v + 1);

      void fetchNewsArticle(
        { date: item.date, seq: item.seq, pressCode: item.pressCode, categoryCode: item.categoryCode },
        controller.signal,
      ).then((result) => {
        if (controller.signal.aborted || bodyAbortRef.current !== controller) return;
        bodyAbortRef.current = null;
        bodyLoadingIdRef.current = null;
        if (result.ok) {
          bodyCacheRef.current.set(item.id, {
            status: "ok",
            pressName: result.data.pressName,
            nodes: sanitizeNewsHtml(result.data.bodyHtml),
          });
        } else {
          bodyCacheRef.current.set(item.id, { status: "error" });
        }
        setBodyVersion((v) => v + 1);
      });
    },
    [abortBodyFetch],
  );

  const toggleItem = useCallback(
    (item: NewsItem) => {
      if (expandedId === item.id) {
        setExpandedId(null);
        return;
      }
      setExpandedId(item.id);
      const cached = bodyCacheRef.current.get(item.id);
      if (cached?.status === "ok" || cached?.status === "loading") return;
      loadArticle(item);
    },
    [expandedId, loadArticle],
  );

  const loadMore = useCallback(() => {
    if (loadingMore || nextCursor === null || !canFetch) return;
    const seq = requestSeqRef.current;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoadingMore(true);
    setLoadMoreError(false);

    const date = listDateRef.current ?? selectedDate ?? currentKstDate();
    const symbol = bySymbol ? code : null;
    void fetchNewsList({ date, symbol, cursor: nextCursor }, controller.signal).then((result) => {
      if (controller.signal.aborted || requestSeqRef.current !== seq) return;
      setLoadingMore(false);
      if (result.ok) {
        setItems((prev) => mergeNewsItems(prev, result.data.items));
        setNextCursor(result.data.nextCursor);
      } else if (!result.cancelled) {
        setLoadMoreError(true);
      }
    });
  }, [loadingMore, nextCursor, canFetch, selectedDate, bySymbol, code]);

  const trimmedQuery = searchQuery.trim();
  const hasQuery = trimmedQuery.length > 0;
  const shownItems = useMemo(() => {
    const titled = filterNewsByTitle(items, searchQuery);
    return scope === "symbol" && code !== null ? titled.filter((item) => isAboutSymbol(item, code)) : titled;
  }, [items, searchQuery, scope, code]);
  const groups = useMemo(
    () =>
      groupNewsByDate(shownItems, selectedDate, hasQuery).map((group) => ({
        date: group.date,
        stories: scope === "symbol" ? storiesOfDay(group.items) : singleStories(group.items),
      })),
    [shownItems, selectedDate, hasQuery, scope],
  );
  const storyCount = groups.reduce((sum, group) => sum + group.stories.length, 0);

  useEffect(() => {
    if (scope !== "symbol" || listStatus !== "ready" || hasQuery || loadMoreError) return;
    if (storyCount >= FILLED_STORIES || items.length < CROWDED_ITEMS || fillPagesRef.current >= MAX_FILL_PAGES) return;
    if (nextCursor === null || loadingMore) return;
    fillPagesRef.current += 1;
    loadMore();
  }, [scope, listStatus, hasQuery, loadMoreError, storyCount, items.length, nextCursor, loadingMore, loadMore]);

  const today = currentKstDate();
  const reader: ArticleReader = {
    expandedId,
    entryOf: (articleId) => bodyCacheRef.current.get(articleId),
    toggle: toggleItem,
    reload: loadArticle,
  };
  const headingText = scope === "all" ? "전체 뉴스" : symbolLabel || "뉴스";

  const renderDateTrigger = () => {
    if (selectedDate !== null) {
      return (
        <span ref={dateAnchorRef} className="news-date-anchor">
          <span className="news-date-chip" data-testid="news-date-chip">
            <button
              type="button"
              className="news-date-chip-btn"
              data-testid="news-date-btn"
              aria-haspopup="dialog"
              aria-expanded={calendarOpen}
              aria-label={`뉴스 날짜 ${formatNewsDateLabel(selectedDate)}`}
              onClick={() => setCalendarOpen((open) => !open)}
            >
              {formatNewsShortDate(selectedDate)}
            </button>
            <button
              type="button"
              className="news-date-chip-x"
              data-testid="news-date-today"
              aria-label="오늘 뉴스로 돌아가기"
              title="오늘로"
              onClick={handleReturnToday}
            >
              ×
            </button>
          </span>
        </span>
      );
    }
    return (
      <span ref={dateAnchorRef} className="news-date-anchor">
        <TextButton
          className="news-date-btn"
          data-testid="news-date-btn"
          aria-haspopup="dialog"
          expanded={calendarOpen}
          aria-label="뉴스 날짜 오늘"
          onClick={() => setCalendarOpen((open) => !open)}
        >
          오늘
        </TextButton>
      </span>
    );
  };

  const renderContent = () => {
    if (bySymbol && code === null) {
      return <UnlinkedEmptyState id={id} />;
    }
    if (bySymbol && code !== null && isIndexCode(code)) {
      return (
        <div className="news-state-wrap">
          <EmptyState
            title="지수는 종목 뉴스를 지원하지 않습니다"
            action="전체 뉴스 보기"
            onAction={() => setScope("all")}
          />
        </div>
      );
    }
    if (listStatus === "loading" || listStatus === "idle") {
      return (
        <div className="news-state-wrap">
          <Skeleton shape="row" label="뉴스 불러오는 중" />
        </div>
      );
    }
    if (listStatus === "error") {
      return (
        <div className="news-state-wrap">
          <ErrorState message="뉴스를 불러오지 못했습니다" retry={() => setReloadToken((n) => n + 1)} />
        </div>
      );
    }
    if (listStatus === "ready" && groups.length === 0) {
      if (hasQuery) {
        return (
          <div className="news-state-wrap">
            <EmptyState title={`“${trimmedQuery}”${particle(trimmedQuery, "이", "가")} 들어간 제목이 없습니다`} />
          </div>
        );
      }
      if (scope === "symbol" && items.length > 0) {
        return (
          <div className="news-state-wrap">
            <EmptyState title={`${symbolLabel}만 다룬 기사가 없습니다`} action="관련 기사 보기" onAction={() => setScope("related")} />
          </div>
        );
      }
      const subject = bySymbol ? symbolLabel || code || "종목" : "전체";
      return (
        <div className="news-state-wrap">
          <EmptyState
            title={`최근 ${subject} 뉴스가 없습니다`}
            action={bySymbol ? "전체 뉴스 보기" : undefined}
            onAction={bySymbol ? () => setScope("all") : undefined}
          />
        </div>
      );
    }
    return (
      <div ref={scrollRef} className="news-scroll" data-testid="news-scroll">
        {groups.map((group) => {
          const rate = bySymbol ? dailyReturns.returns.get(group.date) : undefined;
          const previousClose = dailyReturns.previousCloses.get(group.date);
          const closed =
            bySymbol &&
            rate === undefined &&
            dailyReturns.loaded &&
            (isWeekendKstDate(group.date) ||
              (dailyReturns.earliestDate !== null &&
                dailyReturns.latestDate !== null &&
                group.date > dailyReturns.earliestDate &&
                group.date < dailyReturns.latestDate));
          const line =
            graph && bySymbol && code !== null && previousClose !== undefined
              ? { symbol: code, previousClose, live: live && group.date === today }
              : null;
          return (
            <NewsDay
              key={group.date}
              date={group.date}
              stories={group.stories}
              scope={scope}
              rate={rate}
              closed={closed}
              line={line}
              reader={reader}
              onSelectDate={handleSelectDate}
            />
          );
        })}
        {nextCursor !== null && (
          <div className={loadMoreError ? "news-body-error" : undefined}>
            {loadMoreError && <span>이전 뉴스를 불러오지 못했습니다.</span>}
            <TextButton
              className="news-load-more"
              data-testid="news-load-more"
              disabled={loadingMore}
              onClick={loadMore}
            >
              {loadMoreError ? "다시 시도" : "이전 뉴스 더 보기"}
            </TextButton>
          </div>
        )}
      </div>
    );
  };

  const hideSymbolTitle = collapsed && bySymbol;

  return (
    <div className="news-window">
      <WindowToolbar
        className="news-toolbar"
        data-testid="news-toolbar"
        buttons={hideSymbolTitle && selectedDate === null}
        trailing={
          <>
            {renderDateTrigger()}
            {bySymbol && (
              <TextButton
                data-testid="news-graph-btn"
                pressed={graph}
                title="그날의 주가 선에 기사가 나온 때를 점으로 표시"
                onClick={() => useLayoutStore.getState().setNewsGraph(id, !graph)}
              >
                주가
              </TextButton>
            )}
            <label className="news-search">
              <input
                type="search"
                data-testid="news-search"
                placeholder="제목 검색"
                aria-label="제목 검색"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </label>
            <WindowHeadState windowId={id} text={SCOPE_OPTIONS.find((option) => option.value === scope)!.label as string} />
            <WindowHeadOr windowId={id} slot="inline">
              <Segmented
                className="news-scope"
                label="뉴스 범위"
                variant="plain"
                options={SCOPE_OPTIONS}
                value={scope}
                onChange={setScope}
              />
            </WindowHeadOr>
          </>
        }
      >
        {!hideSymbolTitle && (
          <span className="news-title-label" title={headingText}>
            {headingText}
          </span>
        )}
      </WindowToolbar>
      {calendarOpen && (
        <JumpCalendar
          anchor={dateAnchorRef}
          selectedDate={selectedDate ?? today}
          allowWeekends
          ariaLabel="뉴스 날짜 선택"
          note="주말 뉴스도 볼 수 있음"
          todayLabel="오늘"
          onSelect={handleSelectDate}
          onClose={() => setCalendarOpen(false)}
        />
      )}
      {renderContent()}
    </div>
  );
}
