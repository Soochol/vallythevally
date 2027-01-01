import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import type { MarketFeatured } from "../../../api/generated/MarketFeatured";
import type { MarketFeaturedList } from "../../../api/generated/MarketFeaturedList";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import type { SymbolCode } from "../../../api/generated/SymbolCode";
import { usePublicMode } from "../../../api/serverMode";
import { useMarketBreadth, useMarketFeatured } from "../../../session/marketOverview";
import { formatEokScale } from "../../../lib/format";
import { newsReasonListQuery } from "../../../session/moveReasons";
import { useAccountStore } from "../../../stores/account";
import { useMarketSource } from "../../../stores/kiwoomLink";
import { buildRankingTitle } from "../../home/homeModel";
import { formatAmountWon } from "../../home/homeStocks";
import { StoryIndex, type StoryIndexGroup, type StoryIndexItem } from "../../home/StoryIndex";
import type { HomeRanking } from "../../home/useHomeRanking";
import type { HomeStocks } from "../../home/useHomeStocks";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { RANK_NOT_PREPARED_TEXT } from "../../phone-rank/rankModel";
import { feedBrokerOf } from "../../status/marketFeed";
import { EmptyNote, Loaded, SnapshotBadge } from "../CardPart";
import { formatCount, signedRate, toneOf } from "../marketFormat";
import { MarketSection } from "../MarketSection";
import { sectionOf } from "../marketSections";
import { DayChart, DaysChart, MoversChart, RateHill } from "./BreadthCharts";
import { daysTitle, dayTitle, type FeaturedKind, featuredTitle, leadingMovers, LISTED_KINDS, LISTED_LABEL, type ListedKind, marketCapTitle, mostMovedTitle, moversTitle, upDownOf } from "./breadthStories";
import { RankedList } from "./RankedList";
import { rankedByAmount, rankedByRate, rankedBySize, rankedFeatured, rankedMovers, type RankedStock, reasonsByStock, type StockFacts, themesByStock } from "./rankedStocks";
import "../../home/homeThemes.css";
import "./breadth.css";

const SECTION = sectionOf("breadth");
const SKELETON = { shape: "chart", minHeight: "var(--bd-skeleton)" } as const;
const MOVERS_LISTED = 6;
const LOADING_ROWS = 10;
const NO_STOCKS = [] as const;

const INDEXES = [
  { id: "kospi", name: "코스피", title: "코스피를 움직인 종목" },
  { id: "kosdaq", name: "코스닥", title: "코스닥을 움직인 종목" },
] as const;

const RANKING_LABEL = { tradeAmount: "거래대금", gainers: "상승률", losers: "하락률" } as const;

type BreadthQuery = ReturnType<typeof useMarketBreadth>;

interface Sources {
  readonly breadth: BreadthQuery;
  readonly featured: MarketFeatured | undefined;
  readonly stocks: HomeStocks;
  readonly facts: StockFacts;
  readonly signedIn: boolean;
  readonly seen: boolean;
}

const namesOf = (stocks: readonly { readonly name: string }[]): string =>
  stocks
    .slice(0, 2)
    .map(({ name }) => name)
    .join(" · ");

const listOf = (featured: MarketFeatured | undefined, kind: FeaturedKind): MarketFeaturedList | null => {
  const part = featured?.[kind];
  return part?.status === "ok" ? part.value : null;
};

function Stage({ topic, title, children }: { readonly topic: string; readonly title: string; readonly children: ReactNode }) {
  return (
    <article className="home-story" data-breadth={topic}>
      <h3 className="home-story-title">{title}</h3>
      {children}
    </article>
  );
}

function RankedStage({ topic, title, stocks, today, sources, note, children }: { readonly topic: string; readonly title: string; readonly stocks: readonly RankedStock[]; readonly today: MarketBreadthToday | null; readonly sources: Sources; readonly note?: ReactNode; readonly children?: ReactNode }) {
  const [hotCode, setHotCode] = useState<SymbolCode | null>(null);
  return (
    <article className="home-story" data-breadth={topic}>
      <div className="bd-top">
        <h3 className="home-story-title">{title}</h3>
        {today !== null && <RateHill counts={today.halfPercentCounts} stocks={stocks} hotCode={hotCode} small />}
      </div>
      {note}
      {children ?? <RankedList stocks={stocks} signedIn={sources.signedIn} seen={sources.seen} onPoint={setHotCode} />}
    </article>
  );
}

function MoversStage({ id, name, movers, sources }: { readonly id: string; readonly name: string; readonly movers: MarketIndexMovers; readonly sources: Sources }) {
  const stocks = useMemo(() => rankedMovers(leadingMovers(movers).slice(0, MOVERS_LISTED), sources.facts), [movers, sources.facts]);
  return (
    <Stage topic={id} title={moversTitle(name, movers)}>
      <MoversChart index={name} movers={movers} />
      <RankedList stocks={stocks} signedIn={sources.signedIn} seen={sources.seen} />
    </Stage>
  );
}

function rankingTitle({ kind, rows }: HomeRanking, limitUp: MarketFeaturedList | null): string {
  const first = rows[0];
  if (first === undefined) return RANKING_LABEL[kind];
  if (kind === "tradeAmount") return buildRankingTitle(rows) ?? RANKING_LABEL[kind];
  if (kind === "gainers" && limitUp !== null && limitUp.total > 0) return featuredTitle("limitUp", limitUp.total, limitUp.truncated);
  return mostMovedTitle(first.name, kind === "gainers");
}

function RankingStage({ ranking, today, sources }: { readonly ranking: HomeRanking; readonly today: MarketBreadthToday | null; readonly sources: Sources }) {
  const { feed, kind, rows } = ranking;
  const { facts } = sources;
  const stocks = useMemo(() => (kind === "tradeAmount" ? rankedByAmount(rows, facts) : rankedByRate(rows, facts)), [kind, rows, facts]);
  const instead = (() => {
    if (feed.page === null && feed.notPrepared) return <EmptyState kind="none" title={RANK_NOT_PREPARED_TEXT} />;
    if (feed.page === null && feed.error !== null) return <ErrorState message="순위를 받지 못했습니다" retry={feed.retry} />;
    if (feed.page === null) return <Skeleton label="순위를 불러오는 중" shape="row" rows={LOADING_ROWS} />;
    if (rows.length === 0) return <EmptyState kind="none" title="순위가 비어 있습니다" />;
    return undefined;
  })();
  const note = feed.page !== null && feed.failure !== null && (
    <p role="status" className="home-stale-note">
      갱신하지 못했습니다. 이전 순위를 표시 중입니다.
    </p>
  );
  return (
    <RankedStage topic={kind} title={rankingTitle(ranking, listOf(sources.featured, "limitUp"))} stocks={stocks} today={today} sources={sources} note={note}>
      {instead}
    </RankedStage>
  );
}

function SizeStage({ today, sources }: { readonly today: MarketBreadthToday; readonly sources: Sources }) {
  const stocks = useMemo(() => rankedBySize(today.largest, sources.facts), [today.largest, sources.facts]);
  return <RankedStage topic="marketCap" title={marketCapTitle(today.largest)} stocks={stocks} today={today} sources={sources} />;
}

function FeaturedStage({ kind, list, today, sources }: { readonly kind: ListedKind; readonly list: MarketFeaturedList; readonly today: MarketBreadthToday; readonly sources: Sources }) {
  const stocks = useMemo(() => rankedFeatured(list.stocks, sources.facts), [list.stocks, sources.facts]);
  return <RankedStage topic={kind} title={featuredTitle(kind, list.total, list.truncated)} stocks={stocks} today={today} sources={sources} />;
}

const shownRankings = ({ tradeAmount, gainers, losers }: HomeStocks): readonly HomeRanking[] => [tradeAmount, gainers, losers].filter((ranking) => ranking.connected && ranking.kindOn);

function rankingItem({ kind, rows }: HomeRanking, limitUp: MarketFeaturedList | null): StoryIndexItem {
  const [first, second] = rows;
  const title = RANKING_LABEL[kind];
  if (first === undefined) return { id: kind, title, note: "", value: "" };
  if (kind === "tradeAmount") {
    const won = [first, second].reduce((sum, row) => sum + (row?.figures.kind === "tradeAmount" ? row.figures.tradeAmount : 0), 0);
    return { id: kind, title, note: namesOf(rows), value: formatAmountWon(won) };
  }
  const atLimit = kind === "gainers" && limitUp !== null && limitUp.total > 0;
  return {
    id: kind,
    title,
    note: atLimit ? `상한가 ${formatCount(limitUp.total)}${limitUp.truncated ? "+" : ""} · ${first.name}` : namesOf(rows),
    value: first.changeRate === null ? "" : signedRate(first.changeRate),
    tone: first.changeRate === null ? undefined : toneOf(first.changeRate),
  };
}

function todayItems(today: MarketBreadthToday): readonly StoryIndexItem[] {
  const { up, down, total } = upDownOf(today.counts);
  const day: StoryIndexItem = {
    id: "day",
    title: "종목의 하루",
    note: `오른 종목 ${formatCount(up)} · 내린 종목 ${formatCount(down)}`,
    value: `${Math.round((up / Math.max(1, total)) * 100)}%`,
    tone: up >= down ? "up" : "down",
  };
  const indexes = INDEXES.flatMap(({ id, title }): StoryIndexItem[] => {
    const movers = today[id];
    return movers === null ? [] : [{ id, title, note: namesOf(leadingMovers(movers)), value: signedRate(movers.changeRate), tone: toneOf(movers.changeRate) }];
  });
  return [day, ...indexes];
}

function rankItems(today: MarketBreadthToday | null, { stocks, featured }: Sources): readonly StoryIndexItem[] {
  const limitUp = listOf(featured, "limitUp");
  const rankings = shownRankings(stocks).map((ranking) => rankingItem(ranking, limitUp));
  const largest = today?.largest[0];
  const sizes = today === null || largest === undefined ? [] : [{ id: "marketCap", title: "시가총액", note: namesOf(today.largest), value: formatEokScale(largest.marketCapWon) }];
  const kinds = LISTED_KINDS.flatMap((kind): StoryIndexItem[] => {
    const list = today === null ? null : listOf(featured, kind);
    return list === null ? [] : [{ id: kind, title: LISTED_LABEL[kind], note: namesOf(list.stocks) || "없음", value: `${formatCount(list.total)}${list.truncated ? "+" : ""}` }];
  });
  const amounts = rankings.filter(({ id }) => id === "tradeAmount");
  return [...amounts, ...sizes, ...rankings.filter(({ id }) => id !== "tradeAmount"), ...kinds];
}

function groupsOf(sources: Sources): readonly StoryIndexGroup[] {
  const card = sources.breadth.data;
  const today = card?.today ?? null;
  const days = card?.days.length ?? 0;
  const above = card?.above20Pct ?? null;
  const first = card === undefined ? [{ id: "day", title: "종목의 하루", note: "", value: "" }] : today === null ? [] : todayItems(today);
  const flow = days === 0 ? [] : [{ id: "days", title: `최근 ${days}일`, note: above === null ? "" : "20일선 위에 있는 종목", value: above === null ? "" : `${Math.round(above)}%` }];
  return [
    { title: "오늘", items: first },
    { title: "순위", items: rankItems(today, sources) },
    { title: "흐름", items: flow },
  ].filter(({ items }) => items.length > 0);
}

function TopicStage({ id, sources }: { readonly id: string; readonly sources: Sources }) {
  const { breadth, featured, stocks } = sources;
  const today = breadth.data?.today ?? null;
  const ranking = shownRankings(stocks).find(({ kind }) => kind === id);
  if (ranking !== undefined) return <RankingStage ranking={ranking} today={today} sources={sources} />;
  return (
    <Loaded query={breadth} label="등락 분포" skeleton={SKELETON}>
      {({ days }) => {
        if (today === null || id === "days") {
          return (
            <Stage topic="days" title={daysTitle(days)}>
              <DaysChart days={days} />
            </Stage>
          );
        }
        const index = INDEXES.find((each) => each.id === id);
        const movers = index === undefined ? null : today[index.id];
        if (index !== undefined && movers !== null) return <MoversStage id={index.id} name={index.name} movers={movers} sources={sources} />;
        if (id === "marketCap") return <SizeStage today={today} sources={sources} />;
        const kind = LISTED_KINDS.find((each) => each === id);
        const list = kind === undefined ? null : listOf(featured, kind);
        if (kind !== undefined && list !== null) return <FeaturedStage kind={kind} list={list} today={today} sources={sources} />;
        return (
          <Stage topic="day" title={dayTitle(today)}>
            {today.samples.length > 1 ? <DayChart today={today} /> : <RateHill counts={today.halfPercentCounts} stocks={NO_STOCKS} hotCode={null} />}
          </Stage>
        );
      }}
    </Loaded>
  );
}

function BreadthStories({ sources }: { readonly sources: Sources }) {
  const stage = useRef<HTMLDivElement>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const groups = groupsOf(sources);
  const ids = groups.flatMap((group) => group.items.map((item) => item.id));
  const id = ids.find((each) => each === chosenId) ?? ids[0];
  if (id === undefined) return <EmptyNote>등락과 순위가 없습니다</EmptyNote>;
  return (
    <div className="home-stories bd-stories">
      <div ref={stage} className="home-story-stage bd-stage">
        <TopicStage key={id} id={id} sources={sources} />
      </div>
      <StoryIndex label="등락과 순위 목차" groups={groups} chosenId={id} stage={stage} onChoose={setChosenId} />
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
  const facts = useStockFacts(stocks, breadth.data?.today ?? null, signedIn, inView);
  const settledDay = breadth.data?.phase === "closed" ? breadth.data.today?.date : undefined;
  const waiting = breadth.data === undefined && !breadth.isError;
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} meta={<SnapshotBadge day={settledDay} />}>
      {waiting ? (
        <Skeleton label="등락과 순위를 받는 중" shape="chart" minHeight={SKELETON.minHeight} />
      ) : (
        <BreadthStories sources={{ breadth, featured: signedOut || !supported ? undefined : featured.data, stocks, facts, signedIn, seen: inView }} />
      )}
    </MarketSection>
  );
}
