import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { RankingPage } from "../../api/generated/RankingPage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useVenue } from "../../stores/ui";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { NOT_PREPARED_NOTICE, UNLISTED_NOTICE } from "../ranking/RankingWindow";
import { useDocumentVisible, useRankingFeed } from "../ranking/useRankingFeed";
import { dropPendingOpen, openResult } from "../screener/resultActions";
import { FEED_UNAVAILABLE_TEXT, rankingKindOn } from "../status/marketFeed";
import { openSystemSettings } from "../system-settings/open";
import { Badge } from "../ui/Badge";
import { LiveStatus } from "../ui/LiveStatus";
import { Segmented } from "../ui/Segmented";
import {
  formatScannerPrice,
  formatScannerRate,
  mergeScannerEvents,
  SCANNER_FILTERS,
  type ScannerSignal,
  type ScannerSortKey,
  scannerRankings,
  type SignalFilter,
  type SortDirection,
  sortScannerEvents,
} from "./scannerModel";
import "./scanner.css";
import { linkUserText } from "../status/linkText";

const NOOP = () => {};

const SIGNAL_CLASS: Readonly<Record<ScannerSignal, string>> = {
  VOL: "scn-badge scn-sig-vol",
  GAIN: "scn-badge scn-sig-gain",
  PROG: "scn-badge scn-sig-prog",
};

function useWatched(id: WindowId): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => watchedSymbol(s.layout, id, activeCell, s.groupSymbols));
}

function scaleColumnLabel(filter: SignalFilter): string {
  if (filter === "PROG") return "순매수";
  if (filter === "VOL" || filter === "GAIN") return "거래량";
  return "규모";
}

function latestFetchedAtOf(pages: readonly (RankingPage | null)[]): number | null {
  let latest: number | null = null;
  for (const page of pages) {
    if (page !== null && (latest === null || page.fetchedAt > latest)) latest = page.fetchedAt;
  }
  return latest;
}

export function ScannerWindow({ id }: { id: WindowId }) {
  const queryClient = useQueryClient();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const source = useMarketSource();
  const venue = useVenue();
  const watched = useWatched(id);
  const visible = useDocumentVisible();

  const [filter, setFilter] = useState<SignalFilter>("ALL");
  const [sort, setSort] = useState<ScannerSortKey>("strength");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");
  const [stopped, setStopped] = useState(false);

  const rankings = useMemo(() => scannerRankings(venue), [venue]);
  const volOn = rankingKindOn(source, rankings.VOL.kind);
  const gainOn = rankingKindOn(source, rankings.GAIN.kind);
  const progOn = rankingKindOn(source, rankings.PROG.kind);

  const volActive = filter === "ALL" || filter === "VOL";
  const gainActive = filter === "ALL" || filter === "GAIN";
  const progActive = filter === "ALL" || filter === "PROG";

  const volFeed = useRankingFeed(rankings.VOL, connected && volOn && volActive, !stopped, NOOP);
  const gainFeed = useRankingFeed(rankings.GAIN, connected && gainOn && gainActive, !stopped, NOOP);
  const progFeed = useRankingFeed(rankings.PROG, connected && progOn && progActive, !stopped, NOOP);

  useEffect(() => dropPendingOpen, []);

  const activeFeeds = useMemo(() => {
    const list = [];
    if (volActive && volOn) list.push(volFeed);
    if (progActive && progOn) list.push(progFeed);
    if (gainActive && gainOn) list.push(gainFeed);
    return list;
  }, [volActive, volOn, volFeed, progActive, progOn, progFeed, gainActive, gainOn, gainFeed]);

  const anyActiveKindOn = activeFeeds.length > 0;
  const loadedPages = activeFeeds.map((f) => f.page);
  const hasPage = loadedPages.some((p) => p !== null);
  const anyNotPrepared = activeFeeds.some((f) => f.notPrepared);
  const initialError = activeFeeds.find((f) => f.error !== null)?.error ?? null;
  const refreshFailure = activeFeeds.find((f) => f.failure !== null)?.failure ?? null;
  const loading = connected && anyActiveKindOn && activeFeeds.some((f) => f.page === null && f.error === null && !f.notPrepared);
  const fetchedAt = latestFetchedAtOf(loadedPages);

  const events = useMemo(() => {
    const batches = [
      volActive && volOn ? (volFeed.page?.rows ?? []) : [],
      progActive && progOn ? (progFeed.page?.rows ?? []) : [],
      gainActive && gainOn ? (gainFeed.page?.rows ?? []) : [],
    ];
    const merged = mergeScannerEvents(batches);
    const filtered = filter === "ALL" ? merged : merged.filter((item) => item.signal === filter);
    return sortScannerEvents(filtered, sort, sortDir);
  }, [volActive, volOn, volFeed.page, progActive, progOn, progFeed.page, gainActive, gainOn, gainFeed.page, filter, sort, sortDir]);

  const toggleSort = (key: ScannerSortKey) => {
    if (sort === key) setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    else {
      setSort(key);
      setSortDir("desc");
    }
  };

  const retryAll = () => {
    for (const feed of activeFeeds) feed.retry();
  };

  const ariaSortOf = (key: ScannerSortKey): "ascending" | "descending" | "none" =>
    sort === key ? (sortDir === "asc" ? "ascending" : "descending") : "none";

  return (
    <div className="scn-window" data-testid="scanner-window">
      <div className="scn-head">
        <Segmented<SignalFilter>
          label="스캐너 신호 필터"
          mode="pressed"
          size="xs"
          value={filter}
          options={SCANNER_FILTERS.map((item) => ({ value: item.id, label: item.label }))}
          onChange={setFilter}
        />
        <span className="scn-spacer" />
        <LiveStatus
          fetchedAt={fetchedAt}
          cadence="ranking"
          failure={refreshFailure}
          loading={loading}
          live={connected && anyActiveKindOn && !stopped && visible}
          stopped={stopped}
          loadingLabel="실시간 스캐너 데이터를 받는 중"
          statusTestId="scanner-status"
          dotTestId="scanner-live"
          onToggle={() => setStopped((v) => !v)}
        />
      </div>
      <div className="scn-body">
        {!connected ? (
          <FeedConnectGate message={linkUserText(link)} />
        ) : !anyActiveKindOn ? (
          <div className="scn-state-wrap" data-testid="scanner-unavailable">
            <EmptyState
              title={FEED_UNAVAILABLE_TEXT}
              action="시스템 설정 이어가기"
              onAction={() => openSystemSettings("kiwoom")}
            />
          </div>
        ) : !hasPage && anyNotPrepared ? (
          <EmptyState title={NOT_PREPARED_NOTICE} />
        ) : !hasPage && initialError !== null ? (
          <ErrorState message={initialError} retry={retryAll} />
        ) : !hasPage ? (
          <Skeleton label="실시간 스캐너 데이터를 받는 중" rows={8} />
        ) : events.length === 0 ? (
          <EmptyState title="조건에 맞는 실시간 신호가 없습니다" />
        ) : (
          <>
            <div className="scn-colhead" role="row">
              <span role="columnheader">신호</span>
              <span role="columnheader">종목</span>
              <span role="columnheader" className="scn-num">현재가</span>
              <span role="columnheader" className="scn-num" aria-sort={ariaSortOf("rate")}>
                <button type="button" className="scn-sort-btn" onClick={() => toggleSort("rate")}>
                  등락률
                </button>
              </span>
              <span role="columnheader" className="scn-num" aria-sort={ariaSortOf("scale")}>
                <button type="button" className="scn-sort-btn" onClick={() => toggleSort("scale")}>
                  {scaleColumnLabel(filter)}
                </button>
              </span>
              <span role="columnheader" aria-sort={ariaSortOf("strength")}>
                <button type="button" className="scn-sort-btn" onClick={() => toggleSort("strength")}>
                  트리거
                </button>
              </span>
            </div>
            {events.map((ev) => {
              const active = watched === ev.code;
              const rateClass =
                ev.changeRate === null
                  ? "scn-muted"
                  : ev.changeRate > 0
                    ? "scn-up"
                    : ev.changeRate < 0
                      ? "scn-down"
                      : "";
              return (
                <button
                  key={ev.code}
                  type="button"
                  className={ev.listed ? "scn-row" : "scn-row scn-unlisted"}
                  data-testid={`scanner-row-${ev.code}`}
                  data-active={active ? "" : undefined}
                  aria-current={active ? "true" : undefined}
                  {...symbolDragProps({ code: ev.code, name: ev.name, sourceWindow: id })}
                  onClick={() => {
                    if (ev.listed) void openResult(queryClient, ev.code, id);
                    else useSelectionStore.getState().showToast(UNLISTED_NOTICE);
                  }}
                >
                  <span>
                    <Badge tone="neutral" dot className={SIGNAL_CLASS[ev.signal]}>
                      {ev.signalLabel}
                    </Badge>
                  </span>
                  <span className="truncate">
                    <strong>{ev.name}</strong>
                  </span>
                  <span className={`scn-num${ev.price === null ? " scn-muted" : ""}`}>
                    {formatScannerPrice(ev.price)}
                  </span>
                  <span className={`scn-num ${rateClass}`}>
                    {formatScannerRate(ev.changeRate)}
                  </span>
                  <span className="scn-num">{ev.scale.text}</span>
                  <span className="scn-muted">{ev.detail}</span>
                </button>
              );
            })}
          </>
        )}
      </div>
      {connected && anyActiveKindOn && hasPage && refreshFailure !== null && (
        <footer className="scn-foot" role="status" data-testid="scanner-failure">
          받지 못했습니다 · {refreshFailure}
        </footer>
      )}
    </div>
  );
}
