import { useQuery } from "@tanstack/react-query";
import { type RefObject, useMemo, useState } from "react";
import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import type { MarketFeatured } from "../../../api/generated/MarketFeatured";
import type { MarketFeaturedList } from "../../../api/generated/MarketFeaturedList";
import { usePublicMode } from "../../../api/serverMode";
import { useMarketBreadth, useMarketFeatured } from "../../../session/marketOverview";
import { newsReasonListQuery } from "../../../session/moveReasons";
import { useAccountStore } from "../../../stores/account";
import { useMarketSource } from "../../../stores/kiwoomLink";
import type { HomeRanking } from "../../home/useHomeRanking";
import type { HomeStocks } from "../../home/useHomeStocks";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { RANK_NOT_PREPARED_TEXT } from "../../phone-rank/rankModel";
import { feedBrokerOf } from "../../status/marketFeed";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { EmptyNote, Loaded, SnapshotBadge } from "../CardPart";
import { formatCount } from "../marketFormat";
import { MarketSection } from "../MarketSection";
import { sectionOf } from "../marketSections";
import { BreadthBand } from "./BreadthBand";
import { dayTitle, LISTED_KINDS, LISTED_LABEL } from "./breadthStories";
import { IndexMovers } from "./IndexMovers";
import { RankedList } from "./RankedList";
import { rankedByAmount, rankedByRate, rankedBySize, rankedFeatured, reasonsByStock, type StockFacts, themesByStock } from "./rankedStocks";
import "./breadth.css";

const SECTION = sectionOf("breadth");
const SKELETON = { shape: "chart", minHeight: "var(--bd-skeleton)" } as const;
const BAND_SKELETON = { shape: "chart", minHeight: "var(--bd-band-skeleton)" } as const;
const LOADING_ROWS = 10;
const AMOUNT_LABEL = "거래대금";

const INDEXES = [
  { id: "kospi", name: "코스피", title: "코스피를 움직인 종목" },
  { id: "kosdaq", name: "코스닥", title: "코스닥을 움직인 종목" },
] as const;

const RANKING_LABEL = { tradeAmount: AMOUNT_LABEL, gainers: "상승률", losers: "하락률" } as const;

type FeaturedKind = (typeof LISTED_KINDS)[number] | "limitUp";
type Topic = HomeRanking["kind"] | "marketCap" | (typeof LISTED_KINDS)[number] | "movers";

interface Sources {
  readonly breadth: ReturnType<typeof useMarketBreadth>;
  readonly featured: MarketFeatured | undefined;
  readonly stocks: HomeStocks;
  readonly facts: StockFacts;
  readonly signedIn: boolean;
  readonly seen: boolean;
}

const listOf = (featured: MarketFeatured | undefined, kind: FeaturedKind): MarketFeaturedList | null => {
  const part = featured?.[kind];
  return part?.status === "ok" ? part.value : null;
};

const totalOf = ({ total, truncated }: MarketFeaturedList): string => `${formatCount(total)}${truncated ? "+" : ""}`;

const shownRankings = ({ tradeAmount, gainers, losers }: HomeStocks): readonly HomeRanking[] => [tradeAmount, gainers, losers].filter((ranking) => ranking.connected && ranking.kindOn);

function topicsOf({ breadth, featured, stocks }: Sources): readonly SegmentedOption<Topic>[] {
  const today = breadth.data?.today ?? null;
  const rankings = shownRankings(stocks).map(({ kind }): SegmentedOption<Topic> => ({ value: kind, label: RANKING_LABEL[kind] }));
  if (today === null) return rankings;
  const size: readonly SegmentedOption<Topic>[] = today.largest.length === 0 ? [] : [{ value: "marketCap", label: "시가총액" }];
  const listed = LISTED_KINDS.flatMap((kind): SegmentedOption<Topic>[] => {
    const list = listOf(featured, kind);
    return list === null ? [] : [{ value: kind, label: `${LISTED_LABEL[kind]} ${totalOf(list)}` }];
  });
  const movers: readonly SegmentedOption<Topic>[] = today.kospi === null && today.kosdaq === null ? [] : [{ value: "movers", label: "지수를 움직인 종목" }];
  return [...rankings.filter(({ value }) => value === "tradeAmount"), ...size, ...rankings.filter(({ value }) => value !== "tradeAmount"), ...listed, ...movers];
}

function RankingList({ ranking, sources }: { readonly ranking: HomeRanking; readonly sources: Sources }) {
  const { feed, kind, rows } = ranking;
  const { facts, signedIn, seen } = sources;
  const stocks = useMemo(() => (kind === "tradeAmount" ? rankedByAmount(rows, facts) : rankedByRate(rows, facts)), [kind, rows, facts]);
  if (feed.page === null && feed.notPrepared) return <EmptyState kind="none" title={RANK_NOT_PREPARED_TEXT} />;
  if (feed.page === null && feed.error !== null) return <ErrorState message="순위를 받지 못했습니다" retry={feed.retry} />;
  if (feed.page === null) return <Skeleton label="순위를 불러오는 중" shape="row" rows={LOADING_ROWS} />;
  if (rows.length === 0) return <EmptyState kind="none" title="순위가 비어 있습니다" />;
  return (
    <>
      {feed.failure !== null && (
        <p role="status" className="home-stale-note">
          갱신하지 못했습니다. 이전 순위를 표시 중입니다.
        </p>
      )}
      <RankedList stocks={stocks} measure={AMOUNT_LABEL} signedIn={signedIn} seen={seen} />
    </>
  );
}

function SizeList({ today, sources }: { readonly today: MarketBreadthToday; readonly sources: Sources }) {
  const stocks = useMemo(() => rankedBySize(today.largest, sources.facts), [today.largest, sources.facts]);
  return <RankedList stocks={stocks} measure="시가총액" signedIn={sources.signedIn} seen={sources.seen} />;
}

function FeaturedList({ list, sources }: { readonly list: MarketFeaturedList; readonly sources: Sources }) {
  const stocks = useMemo(() => rankedFeatured(list.stocks, sources.facts), [list.stocks, sources.facts]);
  if (stocks.length === 0) return <EmptyNote>해당하는 종목이 없습니다</EmptyNote>;
  return <RankedList stocks={stocks} measure={AMOUNT_LABEL} signedIn={sources.signedIn} seen={sources.seen} />;
}

function TopicBody({ topic, sources }: { readonly topic: Topic; readonly sources: Sources }) {
  const today = sources.breadth.data?.today ?? null;
  const ranking = shownRankings(sources.stocks).find(({ kind }) => kind === topic);
  if (ranking !== undefined) return <RankingList ranking={ranking} sources={sources} />;
  if (today === null) return null;
  if (topic === "marketCap") return <SizeList today={today} sources={sources} />;
  if (topic === "movers") {
    return (
      <div className="bd-indexes">
        {INDEXES.map(({ id, name, title }) => {
          const movers = today[id];
          return movers === null ? null : <IndexMovers key={id} name={name} title={title} movers={movers} />;
        })}
      </div>
    );
  }
  const kind = LISTED_KINDS.find((each) => each === topic);
  const list = kind === undefined ? null : listOf(sources.featured, kind);
  return list === null ? null : <FeaturedList list={list} sources={sources} />;
}

function BreadthStage({ sources }: { readonly sources: Sources }) {
  const [chosen, setChosen] = useState<Topic | null>(null);
  const topics = topicsOf(sources);
  const topic = (topics.find(({ value }) => value === chosen) ?? topics[0])?.value;
  const limitUp = listOf(sources.featured, "limitUp");
  return (
    <div className="bd-stage">
      <Loaded query={sources.breadth} label="등락 분포" skeleton={BAND_SKELETON}>
        {({ today }) => today !== null && <BreadthBand today={today} limitUp={limitUp === null ? null : totalOf(limitUp)} />}
      </Loaded>
      {topic === undefined ? (
        <EmptyNote>순위가 없습니다</EmptyNote>
      ) : (
        <>
          <Segmented<Topic> label="순위 고르기" mode="pressed" size="sm" className="bd-topics" value={topic} options={topics} onChange={setChosen} />
          <TopicBody key={topic} topic={topic} sources={sources} />
        </>
      )}
    </div>
  );
}

function useStockFacts(stocks: HomeStocks, today: MarketBreadthToday | null, signedIn: boolean, seen: boolean): StockFacts {
  const up = useQuery({ ...newsReasonListQuery("up"), enabled: signedIn && seen });
  const down = useQuery({ ...newsReasonListQuery("down"), enabled: signedIn && seen });
  const themes = stocks.themeBoard.data?.themes;
  const [rising, falling] = [up.data?.items, down.data?.items];
  const largest = today?.largest;
  return useMemo(
    () => ({
      stocks: stocks.byCode,
      largest: new Map(largest?.map((stock) => [stock.code, stock])),
      reasons: reasonsByStock(signedIn ? [...(rising ?? []), ...(falling ?? [])] : []),
      themes: themesByStock(signedIn ? (themes ?? []) : []),
    }),
    [stocks.byCode, largest, rising, falling, themes, signedIn],
  );
}

export function BreadthSection({ sectionRef, inView, stocks, signedOut, enabled }: { readonly sectionRef: RefObject<HTMLElement | null>; readonly inView: boolean; readonly stocks: HomeStocks; readonly signedOut: boolean; readonly enabled: boolean }) {
  const publicMode = usePublicMode();
  const accountPending = useAccountStore((s) => s.status === null);
  const signedIn = !signedOut && !(publicMode && accountPending);
  const supported = publicMode || feedBrokerOf(useMarketSource()) !== "kis";
  const breadth = useMarketBreadth({ enabled });
  const featured = useMarketFeatured({ enabled: enabled && !signedOut && inView && supported });
  const today = breadth.data?.today ?? null;
  const facts = useStockFacts(stocks, today, signedIn, inView);
  const settledDay = breadth.data?.phase === "closed" ? breadth.data.today?.date : undefined;
  const waiting = breadth.data === undefined && !breadth.isError;
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} headline={today === null ? null : dayTitle(today)} meta={<SnapshotBadge day={settledDay} />}>
      {waiting ? (
        <Skeleton label="등락과 순위를 받는 중" shape="chart" minHeight={SKELETON.minHeight} />
      ) : (
        <BreadthStage sources={{ breadth, featured: signedOut || !supported ? undefined : featured.data, stocks, facts, signedIn, seen: inView }} />
      )}
    </MarketSection>
  );
}
