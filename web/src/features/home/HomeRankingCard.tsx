import { useCallback, useId, useMemo, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { direction } from "../../lib/format";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { whaleBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useVenue } from "../../stores/ui";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import {
  buildExploreRanking,
  buildWhaleRankingRows,
  EXPLORE_NOT_PREPARED_TEXT,
  EXPLORE_UNLISTED_TEXT,
  type ExploreWhaleRow,
} from "../phone-explore/exploreModel";
import { signedEok } from "../ranking/rankingFormat";
import { useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import {
  formatHomeRankingMetric,
  HOME_RANKING_LIMIT,
  HOME_RANKING_TABS,
  type HomeRankingTab,
} from "./homeModel";

const NOOP = () => {};
const NOOP_SUBSCRIBE = () => () => {};
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);
const identityName = (code: SymbolCode): string => code;

const RANKING_TAB_ITEMS = HOME_RANKING_TABS.map((item) => ({ id: item.id, label: item.label }));

const isRankingTab = (id: string): id is HomeRankingTab =>
  id === "tradeAmount" || id === "gainers" || id === "losers" || id === "whale";

export function HomeRankingCard() {
  const [tab, setTab] = useState<HomeRankingTab>("tradeAmount");
  const tabPrefix = useId();
  const sendSymbol = useSendSymbol();
  const venue = useVenue();
  const link = useFeedLink();
  const source = useMarketSource();
  const connected = link === null || link.state === "connected";

  const isWhale = tab === "whale";
  const ranking = useMemo<Ranking>(
    () => buildExploreRanking(isWhale ? "tradeAmount" : tab, venue, "all"),
    [isWhale, tab, venue],
  );
  const kindOn = isWhale ? true : rankingKindOn(source, ranking.kind);
  const feed = useRankingFeed(ranking, !isWhale && connected && kindOn, true, NOOP);

  const whaleSnapshot = useSyncExternalStore(
    isWhale ? subscribeWhaleBook : NOOP_SUBSCRIBE,
    () => whaleBook.getSnapshot(),
    () => whaleBook.getSnapshot(),
  );

  const topWhaleBase = useMemo(
    () =>
      isWhale
        ? buildWhaleRankingRows(whaleSnapshot.events, whaleSnapshot.summaries, identityName).slice(
            0,
            HOME_RANKING_LIMIT,
          )
        : [],
    [isWhale, whaleSnapshot.events, whaleSnapshot.summaries],
  );

  const topWhaleCodes = useMemo<readonly SymbolCode[]>(
    () => topWhaleBase.map((row) => row.code),
    [topWhaleBase],
  );

  const whaleInfos = useSymbolInfos(topWhaleCodes);
  const whaleRows = useMemo<readonly ExploreWhaleRow[]>(() => {
    if (topWhaleBase.length === 0) return [];
    const nameMap = new Map<SymbolCode, string>();
    for (const info of whaleInfos) nameMap.set(info.code, info.name);
    return topWhaleBase.map((row) => ({ ...row, name: nameMap.get(row.code) ?? row.code }));
  }, [topWhaleBase, whaleInfos]);

  const rankingRows = useMemo(
    () => (feed.page?.rows ?? []).slice(0, HOME_RANKING_LIMIT),
    [feed.page?.rows],
  );

  const hasRows = isWhale ? whaleRows.length > 0 : rankingRows.length > 0;
  const recordedAt = isWhale
    ? (whaleRows[0]?.lastAt ?? null)
    : (feed.page?.fetchedAt ?? null);

  const onRankingRowClick = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(EXPLORE_UNLISTED_TEXT);
        return;
      }
      sendSymbol({ code: row.code, name: row.name });
    },
    [sendSymbol],
  );

  const onWhaleRowClick = useCallback(
    (row: ExploreWhaleRow) => {
      sendSymbol({ code: row.code, name: row.name });
    },
    [sendSymbol],
  );

  const renderBody = () => {
    if (!connected) {
      return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    }

    if (isWhale) {
      if (whaleSnapshot.availability === "no_source" && whaleRows.length === 0) {
        return <EmptyState kind="none" title="고래 체결 원천이 연결되지 않았습니다" />;
      }
      if (!whaleSnapshot.initialized && whaleSnapshot.events.length === 0) {
        return <EmptyState kind="waiting" title="고래 체결을 기다리는 중입니다" />;
      }
      if (whaleSnapshot.availability !== "ready" && whaleRows.length === 0) {
        return <EmptyState kind="none" title="실시간 아님" />;
      }
      if (whaleRows.length === 0) {
        return <EmptyState kind="none" title="고래 체결이 없습니다" />;
      }
      return (
        <ul className="home-rank-list">
          {whaleRows.map((row) => {
            const dir = direction(row.netWon);
            return (
              <li key={row.code}>
                <button
                  type="button"
                  className="home-rank-row"
                  data-home-symbol={row.code}
                  onClick={() => onWhaleRowClick(row)}
                >
                  <span className="home-rank-no num">{row.rank}</span>
                  <span className="home-rank-identity">
                    <span className="home-rank-name">{row.name}</span>
                    <span className="home-rank-code num">{row.code}</span>
                  </span>
                  <span className="home-rank-metric">
                    <span className="home-rank-primary num" data-tone={dir}>
                      {signedEok(row.netWon)}
                    </span>
                    <span className="home-rank-sub num">
                      매수 {row.buyPct}% · {row.totalCount.toLocaleString("ko-KR")}건
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      );
    }

    if (!kindOn) {
      return <EmptyState kind="none" title="이 순위는 볼 수 없습니다" />;
    }

    if (feed.page === null && feed.notPrepared) {
      return <EmptyState kind="none" title={EXPLORE_NOT_PREPARED_TEXT} />;
    }

    if (feed.page === null && feed.error !== null) {
      return <ErrorState message="순위를 받지 못했습니다" retry={feed.retry} />;
    }

    if (feed.page === null) {
      return <Skeleton label="순위를 불러오는 중" shape="row" rows={HOME_RANKING_LIMIT} />;
    }

    if (rankingRows.length === 0) {
      return <EmptyState kind="none" title="순위가 비어 있습니다" />;
    }

    return (
      <>
        {feed.failure !== null && (
          <div role="status" className="home-stale-note">
            갱신하지 못했습니다 · 이전 순위를 표시 중입니다
          </div>
        )}
        <ul className="home-rank-list">
          {rankingRows.map((row) => {
            const metric = formatHomeRankingMetric(tab, row);
            return (
              <li key={`${row.rank}-${row.code}`}>
                <button
                  type="button"
                  className="home-rank-row"
                  data-home-symbol={row.code}
                  onClick={() => onRankingRowClick(row)}
                >
                  <span className="home-rank-no num">{row.rank}</span>
                  <span className="home-rank-identity">
                    <span className="home-rank-name">{row.name}</span>
                    <span className="home-rank-code num">{row.code}</span>
                  </span>
                  <span className="home-rank-metric">
                    <span className="home-rank-primary num">{metric.primary}</span>
                    {metric.secondary !== null && (
                      <span className="home-rank-sub num">{metric.secondary}</span>
                    )}
                  </span>
                  <span className="home-rank-rate num" data-tone={metric.rate.tone}>
                    {metric.rate.text}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </>
    );
  };

  return (
    <section
      className="home-card"
      data-home-section="ranking"
      data-home-ranking-tab={tab}
      aria-label="국내 주식 순위"
    >
      <div className="home-card-bar">
        <div className="home-card-title-group">
          <h2 className="home-card-title">국내 주식 순위</h2>
          {hasRows && recordedAt !== null && (
            <DataAgeNote recordedAt={recordedAt} cadence="ranking" />
          )}
        </div>
        <Link to="/market?view=breadth" className="home-more-link">
          더 보기 →
        </Link>
      </div>

      <Tabs
        label="순위 종류"
        idPrefix={tabPrefix}
        items={RANKING_TAB_ITEMS}
        value={tab}
        onChange={(next) => {
          if (isRankingTab(next)) setTab(next);
        }}
      />

      <div
        className="home-card-content"
        id={panelDomId(tabPrefix, tab)}
        role="tabpanel"
        aria-labelledby={tabDomId(tabPrefix, tab)}
      >
        {renderBody()}
      </div>
    </section>
  );
}
