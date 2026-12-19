import { useState } from "react";
import type { MarketOverviewHistogramBucket } from "../../api/generated/MarketOverviewHistogramBucket";
import type { MarketOverviewVenueShare } from "../../api/generated/MarketOverviewVenueShare";
import { useMarketDerived, useMarketIndex } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { CardShell, EmptyNote, Loaded, PartView, SnapshotBadge } from "./CardPart";
import { breadthShares, formatOptionalCount } from "./breadth";
import { bucketTone, formatPercent } from "./derivedFormat";
import { formatCount, formatEok } from "./marketFormat";
const XRAY_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-xray)" } as const;

function HistogramPlot({ buckets, preMarketNxt }: { buckets: readonly MarketOverviewHistogramBucket[]; preMarketNxt: boolean }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  if (buckets.length === 0) return <EmptyNote>등락률 분포 표본이 없습니다</EmptyNote>;
  const maxCount = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const totalCount = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  const active = buckets.find((bucket) => bucket.label === (picked ?? hovered)) ?? null;

  return (
    <div className="mk-hist-wrap">
      <div className="mk-hist-meta">
        <span>{preMarketNxt ? `NXT 대상 ${formatCount(totalCount)}종목` : `전체 ${formatCount(totalCount)}종목`}</span>
        <span className="mk-hist-selected" data-testid="histogram-readout">
          {active !== null && `${active.label} · ${formatCount(active.count)}종목 (${formatPercent(active.sharePct)})`}
        </span>
      </div>
      <ol className="mk-hist-bars" aria-label="등락률 9구간 막대">
        {buckets.map((bucket) => {
          const tone = bucketTone(bucket.label);
          const heightPct = Math.max(bucket.count > 0 ? 6 : 0, (bucket.count / maxCount) * 100);
          const selected = picked === bucket.label;
          return (
            <li key={bucket.label} className="mk-hist-col" data-bucket={bucket.label} data-tone={tone}>
              <button
                type="button"
                className="mk-hist-btn"
                aria-pressed={selected}
                aria-label={`${bucket.label} ${formatCount(bucket.count)}종목 ${formatPercent(bucket.sharePct)}`}
                onClick={() => setPicked((current) => (current === bucket.label ? null : bucket.label))}
                onMouseEnter={() => setHovered(bucket.label)}
                onMouseLeave={() => setHovered((current) => (current === bucket.label ? null : current))}
              >
                <span className="mk-hist-count">{formatCount(bucket.count)}</span>
                <span className="mk-hist-track">
                  <i data-tone={tone} style={{ height: `${heightPct}%` }} />
                </span>
                <span className="mk-hist-label">{bucket.label}</span>
                <span className="mk-hist-share">{formatPercent(bucket.sharePct)}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function VenueLine({ share }: { share: MarketOverviewVenueShare }) {
  return (
    <span className="mk-venue-line mk-num" data-testid="venue-share">
      <span className="mk-venue-item" data-venue="krx">KRX 정규장 <b>{formatPercent(share.krxRatioPct)}</b> {formatEok(share.krxTradeValueEok)}</span>
      <span className="mk-venue-item" data-venue="nxt">NXT 대체거래소 <b>{formatPercent(share.nxtRatioPct)}</b> {formatEok(share.nxtTradeValueEok)}</span>
    </span>
  );
}

function sumOf(values: readonly (number | null | undefined)[]): number | null {
  const present = values.filter((value): value is number => value !== null && value !== undefined);
  return present.length === 0 ? null : present.reduce((total, value) => total + value, 0);
}

function BreadthTotals({ enabled }: { enabled: boolean }) {
  const indexOn = useOverviewOn("index");
  const kospi = useMarketIndex("kospi", { enabled: enabled && indexOn }).data?.index;
  const kosdaq = useMarketIndex("kosdaq", { enabled: enabled && indexOn }).data?.index;
  const breadths = [kospi, kosdaq].flatMap((part) => (part?.status === "ok" ? [part.value.breadth] : []));
  const rising = sumOf(breadths.map((breadth) => breadth.rising));
  const flat = sumOf(breadths.map((breadth) => breadth.flat));
  const falling = sumOf(breadths.map((breadth) => breadth.falling));
  const upperLimit = sumOf(breadths.map((breadth) => breadth.upperLimit));
  const lowerLimit = sumOf(breadths.map((breadth) => breadth.lowerLimit));
  const shares = breadthShares({ rising, flat, falling, upperLimit, lowerLimit });
  return (
    <dl className="mk-breadth-totals" aria-label="코스피·코스닥 등락 합계" data-testid="breadth-totals">
      <div className="mk-breadth-pair">
        <dt>상승 <b className="mk-num" data-tone="up">{formatOptionalCount(rising)}</b></dt>
        <dd className="mk-breadth-ratio" role="img" aria-label="상승 보합 하락 비율">
          {shares !== null && (
            <>
              <i data-side="up" style={{ width: `${shares.up}%` }} />
              <i data-side="flat" style={{ width: `${shares.flat}%` }} />
              <i data-side="down" style={{ width: `${shares.down}%` }} />
            </>
          )}
        </dd>
        <dt>하락 <b className="mk-num" data-tone="down">{formatOptionalCount(falling)}</b></dt>
      </div>
      <div><dt>보합</dt><dd className="mk-num">{formatOptionalCount(flat)}</dd></div>
      <div><dt>상한가 · 하한가</dt><dd className="mk-num"><span data-tone="up">{formatOptionalCount(upperLimit)}</span> · <span data-tone="down">{formatOptionalCount(lowerLimit)}</span></dd></div>
    </dl>
  );
}

export function BreadthXrayCard({ enabled }: { enabled: boolean }) {
  const query = useMarketDerived("all", { enabled });
  const preMarketNxt = query.data?.histogramBasis === "nxtPreMarket";
  const venue = query.data?.venueShare;
  return (
    <CardShell
      title="등락 종목"
      card="xray"
      basis={
        <>
          {preMarketNxt && <Badge>NXT 장전</Badge>}
          {venue?.status === "ok" && <SnapshotBadge day={venue.value.snapshotDay} />}
        </>
      }
      controls={venue?.status === "ok" ? <VenueLine share={venue.value} /> : undefined}
    >
      <Loaded query={query} label="등락 종목" skeleton={XRAY_SKELETON}>
        {(card) => (
          <div className="mk-xray-grid">
            <section className="mk-xray-part" aria-label="등락률 9구간 분포">
              <PartView part={card.histogram} onRetry={() => void query.refetch()}>
                {(buckets) => <HistogramPlot buckets={buckets} preMarketNxt={card.histogramBasis === "nxtPreMarket"} />}
              </PartView>
            </section>
            <BreadthTotals enabled={enabled} />
          </div>
        )}
      </Loaded>
    </CardShell>
  );
}
