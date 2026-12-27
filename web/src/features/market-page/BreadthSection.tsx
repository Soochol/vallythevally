import { type RefObject, useMemo, useRef, useState } from "react";
import type { MarketFeatured } from "../../api/generated/MarketFeatured";
import type { MarketFeaturedList } from "../../api/generated/MarketFeaturedList";
import type { MarketFeaturedNote } from "../../api/generated/MarketFeaturedNote";
import type { MarketFeaturedStock } from "../../api/generated/MarketFeaturedStock";
import type { MarketOverviewHistogramBucket } from "../../api/generated/MarketOverviewHistogramBucket";
import type { MarketOverviewMaThrust } from "../../api/generated/MarketOverviewMaThrust";
import type { MarketOverviewVenueShare } from "../../api/generated/MarketOverviewVenueShare";
import { usePublicMode } from "../../api/serverMode";
import { formatKstClock } from "../../lib/time";
import { useMarketDerived, useMarketFeatured, useMarketIndex } from "../../session/marketOverview";
import { useMarketSource } from "../../stores/kiwoomLink";
import { SymbolMark } from "../list/SymbolMark";
import { useSendSymbol } from "../pages/sendSymbol";
import { feedBrokerOf, useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { Segmented } from "../ui/Segmented";
import { HomeSwarmPanel } from "../home/HomeSwarmPanel";
import { NARROW_WIDTH_PX, rateX, swarmAxis } from "../home/swarmLayout";
import type { HomeStocks } from "../home/useHomeStocks";
import { useElementSize } from "../heatmap-page/useElementSize";
import { breadthHeadline } from "./breadthStory";
import { EmptyNote, FeedUnavailable, Loaded, PartView, SnapshotBadge } from "./CardPart";
import { bucketRateRange, bucketText, bucketTone, formatPercent } from "./derivedFormat";
import { formatCount, formatEok, signedRate, toneOf } from "./marketFormat";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { useInView } from "./useInView";
import "./breadth.css";

const SECTION = sectionOf("breadth");
const BUCKETS_SKELETON = { shape: "chart", minHeight: "var(--wl-skeleton-buckets)" } as const;
const FEATURED_SKELETON = { shape: "card", minHeight: "var(--wl-skeleton)" } as const;

const FEATURED_KINDS = [
  { value: "limitUp", label: "상한가" },
  { value: "limitDown", label: "하한가" },
  { value: "newHigh", label: "신고가" },
  { value: "newLow", label: "신저가" },
  { value: "volumeSurge", label: "거래량 급증" },
  { value: "vi", label: "VI 발동" },
] as const;
type FeaturedKind = (typeof FEATURED_KINDS)[number]["value"];

function noteText(note: MarketFeaturedNote): string {
  switch (note.kind) {
    case "limitStreak":
      return `연속 ${note.days}일`;
    case "newExtreme":
      return `${note.days}일 기준`;
    case "volumeSurge":
      return `전일 대비 ${formatCount(Math.round(note.surgeRate))}%`;
    case "vi":
      return [note.viKind === "static" ? "정적" : "동적", ...(note.at === null ? [] : [formatKstClock(note.at)]), `${note.count}회`].join(" · ");
  }
}

function FeaturedRow({ stock, onLight }: { stock: MarketFeaturedStock; onLight: (code: string | null) => void }) {
  const send = useSendSymbol();
  return (
    <li>
      <button
        type="button"
        className="wl-stock"
        data-code={stock.code}
        data-opens-chart=""
        onClick={() => send({ code: stock.code, name: stock.name })}
        onPointerEnter={() => onLight(stock.code)}
        onPointerLeave={() => onLight(null)}
        onFocus={() => onLight(stock.code)}
        onBlur={() => onLight(null)}
      >
        <SymbolMark code={stock.code} name={stock.name} />
        <span className="wl-stock-name">
          <b>{stock.name}</b>
          <small>{noteText(stock.note)}</small>
        </span>
        <span className="wl-stock-value mk-num">
          <b data-tone={stock.changeRate === null ? undefined : toneOf(stock.changeRate)}>{stock.changeRate === null ? "—" : signedRate(stock.changeRate)}</b>
          <small>{stock.price === null ? "—" : formatCount(stock.price)}</small>
        </span>
      </button>
    </li>
  );
}

function BreadthBuckets({ buckets, rates }: { buckets: readonly MarketOverviewHistogramBucket[]; rates: readonly number[] }) {
  const listRef = useRef<HTMLOListElement>(null);
  const { w: width } = useElementSize(listRef);
  const axis = useMemo(() => swarmAxis(rates, width), [rates, width]);
  const onAxis = width >= NARROW_WIDTH_PX;
  const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  const placeOf = (index: number) => {
    const [low, high] = bucketRateRange(index);
    return { left: (rateX(axis, low) + rateX(axis, high)) / 2 };
  };
  return (
    <>
      <p className="wl-total">전체 <b className="mk-num">{formatCount(total)}</b>종목</p>
      <ol ref={listRef} className="wl-buckets" data-axis={onAxis ? "" : undefined} aria-label="등락률 9구간 종목 수">
        {buckets.map((bucket, index) => (
          <li key={bucket.label} data-bucket={bucket.label} style={onAxis ? placeOf(index) : undefined}>
            <b className="mk-num" data-tone={bucketTone(bucket.label)}>{formatCount(bucket.count)}</b>
            <span>{bucketText(bucket.label)}</span>
            <small className="mk-num">{formatPercent(bucket.sharePct)}</small>
          </li>
        ))}
      </ol>
    </>
  );
}

function MovingAverages({ thrust }: { thrust: MarketOverviewMaThrust }) {
  const gauges = [
    { id: "ma5", label: "5일선 위", pct: thrust.above5Pct },
    { id: "ma20", label: "20일선 위", pct: thrust.above20Pct },
    { id: "ma60", label: "60일선 위", pct: thrust.above60Pct },
    { id: "ma200", label: "200일선 위", pct: thrust.above200Pct },
  ] as const;
  return (
    <ul className="wl-averages" aria-label="이동평균선 위 종목 비율">
      {gauges.map(({ id, label, pct }) => (
        <li key={id} data-ma={id}>
          <span>{label}</span>
          <b className="mk-num">{formatPercent(pct)}</b>
          <i aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></i>
        </li>
      ))}
    </ul>
  );
}

function VenueLine({ share }: { share: MarketOverviewVenueShare }) {
  return (
    <p className="wl-venue mk-num" data-testid="venue-share">
      거래대금은 KRX 정규장 {formatEok(share.krxTradeValueEok)}({formatPercent(share.krxRatioPct)}), NXT {formatEok(share.nxtTradeValueEok)}({formatPercent(share.nxtRatioPct)})입니다.
    </p>
  );
}

function useBreadthCounts(enabled: boolean): { rising: number | null; falling: number | null } {
  const indexOn = useOverviewOn("index");
  const kospi = useMarketIndex("kospi", { enabled: enabled && indexOn }).data?.index;
  const kosdaq = useMarketIndex("kosdaq", { enabled: enabled && indexOn }).data?.index;
  if (kospi?.status !== "ok" || kosdaq?.status !== "ok") return { rising: null, falling: null };
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  return {
    rising: add(kospi.value.breadth.rising, kosdaq.value.breadth.rising),
    falling: add(kospi.value.breadth.falling, kosdaq.value.breadth.falling),
  };
}

function featuredList(card: MarketFeatured | undefined, kind: FeaturedKind): MarketFeaturedList | null {
  const part = card?.[kind];
  return part?.status === "ok" ? part.value : null;
}

export function BreadthSection({
  sectionRef,
  stocks,
  signedOut,
  enabled,
}: {
  sectionRef: RefObject<HTMLElement | null>;
  stocks: HomeStocks;
  signedOut: boolean;
  enabled: boolean;
}) {
  const [kind, setKind] = useState<FeaturedKind>("limitUp");
  const [litCode, setLitCode] = useState<string | null>(null);
  const rates = useMemo(() => (stocks.swarm.kind === "ready" ? stocks.swarm.stocks.map((stock) => stock.rate) : []), [stocks.swarm]);
  const inView = useInView(sectionRef);
  const publicMode = usePublicMode();
  const source = useMarketSource();
  const supported = publicMode || feedBrokerOf(source) !== "kis";
  const detailed = enabled && !signedOut;
  const derived = useMarketDerived("all", { enabled: detailed });
  const featured = useMarketFeatured({ enabled: detailed && inView && supported });
  const { rising, falling } = useBreadthCounts(enabled);
  const preMarketNxt = derived.data?.histogramBasis === "nxtPreMarket";
  const snapshotDay = derived.data?.venueShare.status === "ok" ? derived.data.venueShare.value.snapshotDay : undefined;
  const countText = (id: FeaturedKind) => {
    const found = featuredList(featured.data, id);
    return found === null ? "" : ` ${formatCount(found.total)}${found.truncated ? "+" : ""}`;
  };
  return (
    <MarketSection
      section={SECTION}
      sectionRef={sectionRef}
      headline={breadthHeadline(rising, falling)}
      notice={preMarketNxt ? "구간별 종목 수는 NXT 장전 거래 종목만 셉니다" : undefined}
      meta={preMarketNxt ? <Badge>NXT 장전</Badge> : snapshotDay === undefined ? undefined : <SnapshotBadge day={snapshotDay} />}
      actions={supported && !signedOut ? <Segmented<FeaturedKind> label="특징 종목 고르기" mode="pressed" size="sm" value={kind} options={FEATURED_KINDS.map(({ value, label }) => ({ value, label: `${label}${countText(value)}` }))} onChange={setKind} /> : undefined}
    >
      <div className="wl-body" data-solo={signedOut ? "" : undefined}>
        <div className="wl-wall">
          <HomeSwarmPanel stocks={stocks} litCode={litCode} />
          {!signedOut && (
            <Loaded query={derived} label="등락 분포" skeleton={BUCKETS_SKELETON}>
              {(card) => (
                <>
                  <PartView part={card.histogram} onRetry={() => void derived.refetch()}>
                    {(buckets) => buckets.length === 0 ? <EmptyNote>등락률 분포 표본이 없습니다</EmptyNote> : <BreadthBuckets buckets={buckets} rates={rates} />}
                  </PartView>
                  <PartView part={card.maThrust} onRetry={() => void derived.refetch()}>{(thrust) => <MovingAverages thrust={thrust} />}</PartView>
                  {card.venueShare.status === "ok" && <VenueLine share={card.venueShare.value} />}
                </>
              )}
            </Loaded>
          )}
        </div>
        {!signedOut && (
          <div className="wl-featured" data-testid="featured">
            {!supported ? (
              <FeedUnavailable />
            ) : (
              <Loaded query={featured} label="특징 종목" skeleton={FEATURED_SKELETON}>
                {(card) => (
                  <PartView part={card[kind]} onRetry={() => void featured.refetch()}>
                    {(value) => (
                      <>
                        <h3 className="page-part-title">{FEATURED_KINDS.find((entry) => entry.value === kind)!.label}</h3>
                        {value.stocks.length === 0 ? <EmptyNote>해당 종목이 없습니다</EmptyNote> : <ol className="wl-stocks">{value.stocks.map((stock) => <FeaturedRow key={stock.code} stock={stock} onLight={setLitCode} />)}</ol>}
                      </>
                    )}
                  </PartView>
                )}
              </Loaded>
            )}
          </div>
        )}
      </div>
    </MarketSection>
  );
}
