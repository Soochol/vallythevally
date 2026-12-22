import { useRef, useState } from "react";
import type { MarketFeaturedList } from "../../api/generated/MarketFeaturedList";
import type { MarketFeaturedNote } from "../../api/generated/MarketFeaturedNote";
import type { MarketFeaturedStock } from "../../api/generated/MarketFeaturedStock";
import type { MarketOverviewPart } from "../../api/generated/MarketOverviewPart";
import { usePublicMode } from "../../api/serverMode";
import { useMarketFeatured } from "../../session/marketOverview";
import { useMarketSource } from "../../stores/kiwoomLink";
import { formatKstClock } from "../../lib/time";
import { SymbolMark } from "../list/SymbolMark";
import { useSendSymbol } from "../pages/sendSymbol";
import { feedBrokerOf } from "../status/marketFeed";
import { Segmented } from "../ui/Segmented";
import { EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { formatCount, signedRate, toneOf } from "./marketFormat";
import { useInView } from "./useInView";

const SECTION = sectionOf("featured");
const FEATURED_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-featured)" } as const;
const SHOWN_STOCKS = 5;

type Extreme = "high" | "low";

const noteText = (note: MarketFeaturedNote, extreme: Extreme): string => {
  switch (note.kind) {
    case "limitStreak":
      return `연속 ${note.days}일`;
    case "newExtreme":
      return `${note.days}일 ${extreme === "high" ? "신고가" : "신저가"}`;
    case "volumeSurge":
      return `전일 대비 ${formatCount(Math.round(note.surgeRate))}%`;
    case "vi":
      return [note.viKind === "static" ? "정적" : "동적", ...(note.at === null ? [] : [formatKstClock(note.at)]), `${note.count}회`].join(" · ");
  }
};

function StockRow({ stock, extreme }: { stock: MarketFeaturedStock; extreme: Extreme }) {
  const send = useSendSymbol();
  return (
    <li>
      <button type="button" className="mk-rank-row" data-code={stock.code} data-plain="" onClick={() => send({ code: stock.code, name: stock.name })}>
        <SymbolMark code={stock.code} name={stock.name} />
        <span className="mk-rank-name">
          <b>{stock.name}</b>
          <small>{noteText(stock.note, extreme)}</small>
        </span>
        <span className="mk-rank-value mk-num">
          <b data-tone={stock.changeRate === null ? undefined : toneOf(stock.changeRate)}>{stock.changeRate === null ? "—" : signedRate(stock.changeRate)}</b>
          <small>{stock.price === null ? "—" : formatCount(stock.price)}</small>
        </span>
      </button>
    </li>
  );
}

function FeaturedCard<T extends string>({
  id,
  title,
  list,
  extreme = "high",
  toggle,
  onRetry,
}: {
  id: string;
  title: string;
  list: MarketOverviewPart<MarketFeaturedList>;
  extreme?: Extreme;
  toggle?: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (next: T) => void };
  onRetry: () => void;
}) {
  return (
    <section className="mk-card" aria-label={title} data-card={id}>
      <header className="mk-card-head">
        <h3 className="page-part-title">{title}</h3>
        {list.status === "ok" && (
          <span className="mk-card-meta mk-num" data-testid="featured-total">{formatCount(list.value.total)}{list.value.truncated ? "+" : ""}종목</span>
        )}
        {toggle !== undefined && (
          <span className="mk-card-controls">
            <Segmented label={toggle.label} mode="pressed" size="xs" value={toggle.value} options={toggle.options} onChange={toggle.onChange} />
          </span>
        )}
      </header>
      <PartView part={list} onRetry={onRetry}>
        {(value) => value.stocks.length === 0 ? <EmptyNote>해당 종목이 없습니다</EmptyNote> : <ol className="mk-rank-list">{value.stocks.slice(0, SHOWN_STOCKS).map((stock) => <StockRow key={stock.code} stock={stock} extreme={extreme} />)}</ol>}
      </PartView>
    </section>
  );
}

const LIMIT_OPTIONS = [
  { value: "limitUp", label: "상한" },
  { value: "limitDown", label: "하한" },
] as const;

const EXTREME_OPTIONS = [
  { value: "high", label: "신고" },
  { value: "low", label: "신저" },
] as const;

export function FeaturedSection({ enabled }: { enabled: boolean }) {
  const [limit, setLimit] = useState<"limitUp" | "limitDown">("limitUp");
  const [extreme, setExtreme] = useState<Extreme>("high");
  const publicMode = usePublicMode();
  const source = useMarketSource();
  const supported = publicMode || feedBrokerOf(source) !== "kis";
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef);
  const query = useMarketFeatured({ enabled: enabled && inView && supported });
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef}>
      {!supported ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="특징 종목" skeleton={FEATURED_SKELETON}>
          {(card) => {
            const retry = () => void query.refetch();
            return (
              <div className="mk-quad" data-testid="featured">
                <FeaturedCard id="limit" title={limit === "limitUp" ? "상한가" : "하한가"} list={card[limit]} toggle={{ label: "상한가·하한가", value: limit, options: LIMIT_OPTIONS, onChange: setLimit }} onRetry={retry} />
                <FeaturedCard id="extreme" title={extreme === "high" ? "신고가" : "신저가"} list={extreme === "high" ? card.newHigh : card.newLow} extreme={extreme} toggle={{ label: "신고가·신저가", value: extreme, options: EXTREME_OPTIONS, onChange: setExtreme }} onRetry={retry} />
                <FeaturedCard id="surge" title="거래량 급증" list={card.volumeSurge} onRetry={retry} />
                <FeaturedCard id="vi" title="VI 발동" list={card.vi} onRetry={retry} />
              </div>
            );
          }}
        </Loaded>
      )}
    </MarketSection>
  );
}
