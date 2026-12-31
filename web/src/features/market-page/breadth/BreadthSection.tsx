import { type ReactNode, useRef, useState } from "react";
import type { MarketBreadthCard } from "../../../api/generated/MarketBreadthCard";
import type { MarketFeatured } from "../../../api/generated/MarketFeatured";
import type { MarketFeaturedList } from "../../../api/generated/MarketFeaturedList";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import { usePublicMode } from "../../../api/serverMode";
import { useMarketBreadth, useMarketFeatured } from "../../../session/marketOverview";
import { useMarketSource } from "../../../stores/kiwoomLink";
import { StoryIndex, type StoryIndexGroup, type StoryIndexItem } from "../../home/StoryIndex";
import { SymbolMark } from "../../list/SymbolMark";
import { useSendSymbol } from "../../pages/sendSymbol";
import { feedBrokerOf } from "../../status/marketFeed";
import { EmptyNote, Loaded, SnapshotBadge } from "../CardPart";
import { formatCount, signedRate, toneOf } from "../marketFormat";
import { MarketSection } from "../MarketSection";
import { sectionOf } from "../marketSections";
import { useInView } from "../useInView";
import { DayChart, DaysChart, MoversChart, RateHill } from "./BreadthCharts";
import { daysTitle, dayTitle, FEATURED_KINDS, FEATURED_LABEL, featuredTitle, type FeaturedKind, leadingMovers, moversTitle, noteText, signedPointsPct, upDownOf } from "./breadthStories";
import "../../home/homeThemes.css";
import "./breadth.css";

const SECTION = sectionOf("breadth");
const SKELETON = { shape: "chart", minHeight: "var(--bd-skeleton)" } as const;
const NAMES_SHOWN = 3;
const MOVERS_LISTED = 6;
const STOCKS_LISTED = 9;
const NO_STOCKS = [] as const;

const INDEXES = [
  { id: "kospi", name: "코스피", title: "코스피를 움직인 종목" },
  { id: "kosdaq", name: "코스닥", title: "코스닥을 움직인 종목" },
] as const;

interface ListedStock {
  readonly code: string;
  readonly name: string;
  readonly note: string;
  readonly rate: number | null;
}

function StockList({ stocks, onPoint }: { readonly stocks: readonly ListedStock[]; readonly onPoint?: (code: string | null) => void }) {
  const send = useSendSymbol();
  const [allShown, setAllShown] = useState(false);
  const shown = allShown ? stocks : stocks.slice(0, STOCKS_LISTED);
  return (
    <>
      <ul className="home-story-stocks" aria-label="종목" data-all="true" onPointerLeave={() => onPoint?.(null)}>
        {shown.map((stock) => (
          <li key={stock.code}>
            <button
              type="button"
              data-home-symbol={stock.code}
              data-opens-chart=""
              onPointerEnter={(event) => event.pointerType !== "touch" && onPoint?.(stock.code)}
              onClick={() => send({ code: stock.code, name: stock.name })}
            >
              <SymbolMark code={stock.code} name={stock.name} size="list" />
              <span className="home-story-stock">
                <span>{stock.name}</span>
                <small className="num">{stock.note}</small>
              </span>
              <b className="num" data-tone={stock.rate === null ? undefined : toneOf(stock.rate)}>
                {stock.rate === null ? "—" : signedRate(stock.rate)}
              </b>
            </button>
          </li>
        ))}
      </ul>
      {shown.length < stocks.length && (
        <button type="button" className="home-story-more bd-more" onClick={() => setAllShown(true)}>
          {stocks.length - shown.length}종목 더
        </button>
      )}
    </>
  );
}

function Stage({ topic, label, title, children }: { readonly topic: string; readonly label: string; readonly title: string; readonly children: ReactNode }) {
  return (
    <article className="home-story" data-breadth={topic}>
      <div className="home-story-meta">
        <strong>{label}</strong>
      </div>
      <h3 className="home-story-title">{title}</h3>
      {children}
    </article>
  );
}

function MoversStage({ id, name, movers }: { readonly id: string; readonly name: string; readonly movers: MarketIndexMovers }) {
  const stocks = leadingMovers(movers)
    .slice(0, MOVERS_LISTED)
    .map((mover) => ({ code: mover.code, name: mover.name, note: `지수 ${signedPointsPct(mover.indexPointsPct)}`, rate: mover.changeRate }));
  return (
    <Stage topic={id} label={name} title={moversTitle(name, movers)}>
      <MoversChart index={name} movers={movers} />
      <StockList stocks={stocks} />
    </Stage>
  );
}

function FeaturedStage({ kind, list, counts }: { readonly kind: FeaturedKind; readonly list: MarketFeaturedList; readonly counts: readonly number[] }) {
  const [hotCode, setHotCode] = useState<string | null>(null);
  return (
    <Stage topic={kind} label={FEATURED_LABEL[kind]} title={featuredTitle(kind, list.total, list.truncated)}>
      <RateHill counts={counts} stocks={list.stocks} hotCode={hotCode} />
      <StockList stocks={list.stocks.map((stock) => ({ code: stock.code, name: stock.name, note: noteText(stock.note), rate: stock.changeRate }))} onPoint={setHotCode} />
    </Stage>
  );
}

const listOf = (featured: MarketFeatured | undefined, kind: FeaturedKind): MarketFeaturedList | null => {
  const part = featured?.[kind];
  return part?.status === "ok" ? part.value : null;
};

function groupsOf({ today, days, above20Pct }: MarketBreadthCard, featured: MarketFeatured | undefined): readonly StoryIndexGroup[] {
  const groups: StoryIndexGroup[] = [];
  if (today !== null) {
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
      if (movers === null) return [];
      const names = leadingMovers(movers).slice(0, 2).map((mover) => mover.name);
      return [{ id, title, note: names.join(" · "), value: signedRate(movers.changeRate), tone: toneOf(movers.changeRate) }];
    });
    groups.push({ title: "오늘", items: [day, ...indexes] });
    const kinds = FEATURED_KINDS.flatMap((kind): StoryIndexItem[] => {
      const list = listOf(featured, kind);
      if (list === null) return [];
      const names = list.stocks.slice(0, NAMES_SHOWN).map((stock) => stock.name);
      return [{ id: kind, title: FEATURED_LABEL[kind], note: names.length === 0 ? "없음" : names.join(" · "), value: `${formatCount(list.total)}${list.truncated ? "+" : ""}` }];
    });
    if (kinds.length > 0) groups.push({ title: "특징 종목", items: kinds });
  }
  if (days.length > 0) {
    groups.push({ title: "흐름", items: [{ id: "days", title: `최근 ${days.length}일`, note: above20Pct === null ? "" : "20일선 위에 있는 종목", value: above20Pct === null ? "" : `${Math.round(above20Pct)}%` }] });
  }
  return groups;
}

function TopicStage({ id, card, featured }: { readonly id: string; readonly card: MarketBreadthCard; readonly featured: MarketFeatured | undefined }) {
  const { today, days } = card;
  if (today === null || id === "days") {
    return (
      <Stage topic="days" label={`최근 ${days.length}일`} title={daysTitle(days)}>
        <DaysChart days={days} />
      </Stage>
    );
  }
  const index = INDEXES.find((each) => each.id === id);
  const movers = index === undefined ? null : today[index.id];
  if (index !== undefined && movers !== null) return <MoversStage id={index.id} name={index.name} movers={movers} />;
  const kind = FEATURED_KINDS.find((each) => each === id);
  const list = kind === undefined ? null : listOf(featured, kind);
  if (kind !== undefined && list !== null) return <FeaturedStage kind={kind} list={list} counts={today.halfPercentCounts} />;
  return (
    <Stage topic="day" label="종목의 하루" title={dayTitle(today)}>
      {today.samples.length > 1 ? <DayChart today={today} /> : <RateHill counts={today.halfPercentCounts} stocks={NO_STOCKS} hotCode={null} />}
    </Stage>
  );
}

function BreadthStories({ card, featured }: { readonly card: MarketBreadthCard; readonly featured: MarketFeatured | undefined }) {
  const stage = useRef<HTMLDivElement>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const groups = groupsOf(card, featured);
  const ids = groups.flatMap((group) => group.items.map((item) => item.id));
  const id = ids.find((each) => each === chosenId) ?? ids[0];
  if (id === undefined) return <EmptyNote>등락 분포가 없습니다</EmptyNote>;
  return (
    <div className="home-stories">
      <div ref={stage} className="home-story-stage">
        <TopicStage key={id} id={id} card={card} featured={featured} />
      </div>
      <StoryIndex label="등락 분포 목차" groups={groups} chosenId={id} stage={stage} onChoose={setChosenId} />
    </div>
  );
}

export function BreadthSection({ signedOut, enabled }: { readonly signedOut: boolean; readonly enabled: boolean }) {
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef);
  const publicMode = usePublicMode();
  const supported = publicMode || feedBrokerOf(useMarketSource()) !== "kis";
  const breadth = useMarketBreadth({ enabled });
  const featured = useMarketFeatured({ enabled: enabled && !signedOut && inView && supported });
  const settledDay = breadth.data?.phase === "closed" ? breadth.data.today?.date : undefined;
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} meta={<SnapshotBadge day={settledDay} />}>
      <Loaded query={breadth} label="등락 분포" skeleton={SKELETON}>
        {(card) => <BreadthStories card={card} featured={signedOut || !supported ? undefined : featured.data} />}
      </Loaded>
    </MarketSection>
  );
}
