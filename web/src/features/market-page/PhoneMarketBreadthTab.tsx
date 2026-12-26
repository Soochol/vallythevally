import { useState } from "react";
import type { MarketFeaturedNote } from "../../api/generated/MarketFeaturedNote";
import type { MarketFeaturedStock } from "../../api/generated/MarketFeaturedStock";
import type { MarketOverviewDisclosureItem } from "../../api/generated/MarketOverviewDisclosureItem";
import type { MarketOverviewHistogramBucket } from "../../api/generated/MarketOverviewHistogramBucket";
import type { MarketOverviewMaHistoryPoint } from "../../api/generated/MarketOverviewMaHistoryPoint";
import { serverNow, useServerClock } from "../../api/serverClock";
import { usePublicMode } from "../../api/serverMode";
import { kstIsoDate } from "../../lib/kst";
import { formatKstClock } from "../../lib/time";
import { useMarketDerived, useMarketFeatured, useMarketIndex, useMarketPro } from "../../session/marketOverview";
import { useMarketSource } from "../../stores/kiwoomLink";
import { ExternalLinkIcon } from "../../ui/icons";
import { SymbolMark } from "../list/SymbolMark";
import { useSendSymbol } from "../pages/sendSymbol";
import { feedBrokerOf, useOverviewOn } from "../status/marketFeed";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { formatOptionalCount } from "./breadth";
import { EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { bucketTone, formatPercent, maSparklinePath, maSparklinePoints, thrustToneOf } from "./derivedFormat";
import { formatCount, signedRate, toneOf } from "./marketFormat";
import {
  dartReportUrl,
  DISCLOSURE_FILTERS,
  disclosureCategoryLabel,
  disclosureCountFor,
  disclosureTitle,
  filterDisclosures,
  formatReceiptDay,
  groupDisclosuresByDay,
  type DisclosureFilter,
} from "./proFormat";

const BOUNDARY_TICKS = ["−10", "−5", "−2", "−0.5", "+0.5", "+2", "+5", "+10%"] as const;
const SPARK_W = 280;
const SPARK_H = 88;
const SHOWN_FEATURED = 5;

type FeaturedTab = "limit" | "extreme" | "surge" | "vi";
type ExtremeSide = "high" | "low";

const FEATURED_TABS: readonly { readonly id: FeaturedTab; readonly label: string }[] = [
  { id: "limit", label: "상·하한가" },
  { id: "extreme", label: "신고·신저" },
  { id: "surge", label: "거래량 급증" },
  { id: "vi", label: "VI 발동" },
];

const LIMIT_OPTIONS: readonly SegmentedOption<"limitUp" | "limitDown">[] = [
  { value: "limitUp", label: "상한" },
  { value: "limitDown", label: "하한" },
];

const EXTREME_OPTIONS: readonly SegmentedOption<ExtremeSide>[] = [
  { value: "high", label: "신고" },
  { value: "low", label: "신저" },
];

function sumOf(values: readonly (number | null | undefined)[]): number | null {
  const present = values.filter((value): value is number => value !== null && value !== undefined);
  return present.length === 0 ? null : present.reduce((total, value) => total + value, 0);
}

const shortDate = (date: string): string => date.slice(5).replace("-", ".");

const noteText = (note: MarketFeaturedNote, extreme: ExtremeSide): string => {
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

function PhoneHistogram({ buckets }: { readonly buckets: readonly MarketOverviewHistogramBucket[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  if (buckets.length === 0) return <EmptyNote>등락률 분포 표본이 없습니다</EmptyNote>;
  const maxCount = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const active = buckets.find((bucket) => bucket.label === picked) ?? null;

  return (
    <>
      <div className="phone-mk-hist-readout" data-testid="phone-histogram-readout">
        {active !== null
          ? `${active.label} · ${formatCount(active.count)}종목 (${formatPercent(active.sharePct)})`
          : "구간 막대를 누르면 비율을 봅니다"}
      </div>
      <ol className="phone-mk-hist-bars" aria-label="등락률 9구간 막대">
        {buckets.map((bucket) => {
          const tone = bucketTone(bucket.label);
          const heightPct = bucket.count === 0 ? 0 : Math.max(6, Math.round((bucket.count / maxCount) * 100));
          const selected = picked === bucket.label;
          return (
            <li key={bucket.label} className="phone-mk-hist-col" data-bucket={bucket.label}>
              <button
                type="button"
                className="phone-mk-hist-btn"
                aria-pressed={selected}
                aria-label={`${bucket.label} ${formatCount(bucket.count)}종목 ${formatPercent(bucket.sharePct)}`}
                onClick={() => setPicked((current) => (current === bucket.label ? null : bucket.label))}
              >
                <span className="phone-mk-hist-num">{formatCount(bucket.count)}</span>
                <span className="phone-mk-hist-track" aria-hidden="true">
                  <i className="phone-mk-hist-fill" data-tone={tone} style={{ height: `${heightPct}%` }} />
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {buckets.length === 9 && (
        <div className="phone-mk-hist-ticks" aria-hidden="true" data-testid="phone-breadth-ticks">
          {BOUNDARY_TICKS.map((tick, index) => (
            <span
              key={tick}
              className="phone-mk-hist-tick"
              data-testid="phone-breadth-tick"
              style={{ left: `${((index + 1) / 9) * 100}%` }}
            >
              {tick}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function PhoneMaSparkline({ history }: { readonly history: readonly MarketOverviewMaHistoryPoint[] }) {
  if (history.length === 0) return <EmptyNote>20거래일 추이 자료가 없습니다</EmptyNote>;
  const points = maSparklinePoints(history, SPARK_W, SPARK_H);
  const path = maSparklinePath(history, SPARK_W, SPARK_H);
  const single = points.length === 1 ? points[0]! : null;
  const first = history[0]!;
  const last = history.at(-1)!;
  return (
    <div className="mk-ma-spark">
      <div className="mk-ma-spark-head">
        <span>20일선 위 비율 추이 ({history.length}거래일)</span>
        <strong className="mk-num">{formatPercent(last.above20Pct)}</strong>
      </div>
      <div className="mk-ma-plot">
        <svg
          className="mk-ma-svg"
          viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
          role="img"
          aria-label={`20일선 위 비율 ${history.length}거래일 추이 최신 ${formatPercent(last.above20Pct)}`}
          preserveAspectRatio="none"
        >
          <line className="mk-ma-midline" x1={0} x2={SPARK_W} y1={SPARK_H / 2} y2={SPARK_H / 2} vectorEffect="non-scaling-stroke" />
          <path className="mk-ma-path" d={path} vectorEffect="non-scaling-stroke" />
          {single !== null && <circle className="mk-ma-dot" cx={single.x} cy={single.y} r={3} />}
        </svg>
      </div>
      <div className="mk-ma-dates" aria-hidden="true">
        <span>{shortDate(first.date)}</span>
        <span>50% 기준</span>
        <span>{shortDate(last.date)}</span>
      </div>
    </div>
  );
}

function PhoneBreadthBlock({ enabled }: { readonly enabled: boolean }) {
  const indexOn = useOverviewOn("index");
  const kospi = useMarketIndex("kospi", { enabled: enabled && indexOn }).data?.index;
  const kosdaq = useMarketIndex("kosdaq", { enabled: enabled && indexOn }).data?.index;
  const derived = useMarketDerived("all", { enabled });

  const breadths = [kospi, kosdaq].flatMap((part) => (part?.status === "ok" ? [part.value.breadth] : []));
  const rising = sumOf(breadths.map((entry) => entry.rising));
  const flat = sumOf(breadths.map((entry) => entry.flat));
  const falling = sumOf(breadths.map((entry) => entry.falling));
  const upperLimit = sumOf(breadths.map((entry) => entry.upperLimit));
  const lowerLimit = sumOf(breadths.map((entry) => entry.lowerLimit));
  const venue = derived.data?.venueShare.status === "ok" ? derived.data.venueShare.value : null;

  return (
    <>
      <section className="phone-mk-sec" aria-label="등락 분포" data-testid="phone-breadth-distribution">
        <div className="phone-mk-breadth-card">
          <div className="phone-mk-breadth-top">
            <span className="phone-mk-breadth-side">
              <b className="phone-mk-breadth-big" data-tone="up">{formatOptionalCount(rising)}</b>
              <span className="phone-mk-breadth-tag">오른 종목</span>
            </span>
            <span className="phone-mk-breadth-mid">보합 {formatOptionalCount(flat)}</span>
            <span className="phone-mk-breadth-side">
              <span className="phone-mk-breadth-tag">내린 종목</span>
              <b className="phone-mk-breadth-big" data-tone="down">{formatOptionalCount(falling)}</b>
            </span>
          </div>

          <div className="phone-mk-breadth-sub">
            <span>
              상한가 <b data-tone="up">{formatOptionalCount(upperLimit)}</b> · 하한가{" "}
              <b data-tone="down">{formatOptionalCount(lowerLimit)}</b>
            </span>
            {venue !== null && (
              <span>
                KRX {formatPercent(venue.krxRatioPct)} · NXT {formatPercent(venue.nxtRatioPct)}
              </span>
            )}
          </div>

          <Loaded query={derived} label="등락 분포" skeleton={{ shape: "chart", minHeight: "var(--mk-skeleton-xray)" }}>
            {(card) => (
              <PartView part={card.histogram} onRetry={() => void derived.refetch()}>
                {(buckets) => <PhoneHistogram buckets={buckets} />}
              </PartView>
            )}
          </Loaded>
        </div>
      </section>

      <section className="phone-mk-sec" aria-label="이동평균선 위 종목" data-testid="phone-ma-thrust">
        <div className="phone-mk-sec-top">
          <h2 className="phone-mk-sec-title">이동평균선 위 종목</h2>
          {derived.data?.maThrust.status === "ok" && (
            <span className="phone-mk-sec-meta">표본 {formatCount(derived.data.maThrust.value.totalStocks)}종목</span>
          )}
        </div>
        <Loaded query={derived} label="이동평균선 위 종목" skeleton={{ shape: "chart", minHeight: "var(--mk-skeleton-derived)" }}>
          {(card) => (
            <PartView part={card.maThrust} onRetry={() => void derived.refetch()}>
              {(thrust) => {
                const items = [
                  { id: "ma5", label: "5일선", pct: thrust.above5Pct },
                  { id: "ma20", label: "20일선", pct: thrust.above20Pct },
                  { id: "ma60", label: "60일선", pct: thrust.above60Pct },
                  { id: "ma200", label: "200일선", pct: thrust.above200Pct },
                ] as const;
                return (
                  <div className="phone-mk-panel">
                    <div className="phone-mk-kv-grid">
                      {items.map((item) => (
                        <div key={item.id} className="phone-mk-kv-item">
                          <span className="phone-mk-kv-key">{item.label}</span>
                          <span className="phone-mk-kv-val" data-tone={thrustToneOf(item.pct)}>
                            {formatPercent(item.pct)}
                          </span>
                        </div>
                      ))}
                    </div>
                    <PhoneMaSparkline history={thrust.history20d} />
                  </div>
                );
              }}
            </PartView>
          )}
        </Loaded>
      </section>
    </>
  );
}

function PhoneFeaturedRow({ stock, extreme }: { readonly stock: MarketFeaturedStock; readonly extreme: ExtremeSide }) {
  const send = useSendSymbol();
  return (
    <li>
      <button
        type="button"
        className="phone-mk-featured-row"
        data-code={stock.code}
        onClick={() => send({ code: stock.code, name: stock.name })}
      >
        <SymbolMark code={stock.code} name={stock.name} />
        <span className="mk-rank-name">
          <b data-symbol-name="">{stock.name}</b>
          <small>{noteText(stock.note, extreme)}</small>
        </span>
        <span className="mk-rank-value mk-num">
          <b data-tone={stock.changeRate === null ? "flat" : toneOf(stock.changeRate)}>
            {stock.changeRate === null ? "—" : signedRate(stock.changeRate)}
          </b>
          <small>{stock.price === null ? "—" : formatCount(stock.price)}</small>
        </span>
      </button>
    </li>
  );
}

function PhoneFeaturedBlock({ enabled }: { readonly enabled: boolean }) {
  const [tab, setTab] = useState<FeaturedTab>("limit");
  const [limit, setLimit] = useState<"limitUp" | "limitDown">("limitUp");
  const [extreme, setExtreme] = useState<ExtremeSide>("high");
  const publicMode = usePublicMode();
  const source = useMarketSource();
  const supported = publicMode || feedBrokerOf(source) !== "kis";
  const query = useMarketFeatured({ enabled: enabled && supported });

  return (
    <section className="phone-mk-sec" aria-label="특징 종목" data-testid="phone-market-featured">
      <div className="phone-mk-sec-top">
        <h2 className="phone-mk-sec-title">특징 종목</h2>
      </div>

      <div className="phone-mk-pills" role="group" aria-label="특징 종목 갈래">
        {FEATURED_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="phone-mk-pill"
            aria-pressed={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {!supported ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="특징 종목" skeleton={{ shape: "card", minHeight: "var(--mk-skeleton-featured)" }}>
          {(card) => {
            const activePart =
              tab === "limit"
                ? card[limit]
                : tab === "extreme"
                  ? extreme === "high"
                    ? card.newHigh
                    : card.newLow
                  : tab === "surge"
                    ? card.volumeSurge
                    : card.vi;
            return (
              <div className="phone-mk-featured-card">
                {(tab === "limit" || tab === "extreme" || activePart.status === "ok") && (
                  <div className="phone-mk-featured-subbar">
                    {tab === "limit" ? (
                      <Segmented
                        label="상한가·하한가"
                        mode="pressed"
                        size="sm"
                        variant="plain"
                        value={limit}
                        options={LIMIT_OPTIONS}
                        onChange={(next) => setLimit(next)}
                      />
                    ) : tab === "extreme" ? (
                      <Segmented
                        label="신고가·신저가"
                        mode="pressed"
                        size="sm"
                        variant="plain"
                        value={extreme}
                        options={EXTREME_OPTIONS}
                        onChange={(next) => setExtreme(next)}
                      />
                    ) : (
                      <span />
                    )}
                    {activePart.status === "ok" && (
                      <span className="phone-mk-sec-meta">
                        {formatCount(activePart.value.total)}{activePart.value.truncated ? "+" : ""}종목
                      </span>
                    )}
                  </div>
                )}

                <PartView part={activePart} onRetry={() => void query.refetch()}>
                  {(list) =>
                    list.stocks.length === 0 ? (
                      <EmptyNote>해당 종목이 없습니다</EmptyNote>
                    ) : (
                      <ol className="phone-mk-featured-list">
                        {list.stocks.slice(0, SHOWN_FEATURED).map((stock) => (
                          <PhoneFeaturedRow key={stock.code} stock={stock} extreme={extreme} />
                        ))}
                      </ol>
                    )
                  }
                </PartView>
              </div>
            );
          }}
        </Loaded>
      )}
    </section>
  );
}

function PhoneDisclosureRow({ item }: { readonly item: MarketOverviewDisclosureItem }) {
  const send = useSendSymbol();
  const reportUrl = dartReportUrl(item.receiptNo);
  return (
    <li className="phone-mk-disc-item" data-code={item.code} data-category={item.category}>
      <button
        type="button"
        className="phone-mk-disc-btn"
        onClick={() => send({ code: item.code, name: item.name })}
      >
        <span className="phone-mk-disc-title">{disclosureTitle(item.reportName)}</span>
        <span className="phone-mk-disc-meta">
          <span data-symbol-name="">{item.name}</span>
          <span>{disclosureCategoryLabel(item.category)}</span>
          <span data-tone={item.changeRate === null ? "flat" : toneOf(item.changeRate)}>
            {item.changeRate === null ? "—" : signedRate(item.changeRate)}
          </span>
        </span>
      </button>
      {reportUrl !== null && (
        <a
          className="phone-mk-disc-link"
          href={reportUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${item.name} 공시 원문, 새 탭`}
        >
          <ExternalLinkIcon size={16} />
        </a>
      )}
    </li>
  );
}

function PhoneDisclosuresBlock({ enabled }: { readonly enabled: boolean }) {
  const query = useMarketPro("all", { enabled });
  const [filter, setFilter] = useState<DisclosureFilter>("all");
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = kstIsoDate(Math.floor(serverNow(serverTimeOrigin) / 1000));
  const radar = query.data?.disclosures.status === "ok" ? query.data.disclosures.value : null;

  return (
    <section className="phone-mk-sec" aria-label="공시" data-testid="phone-market-disclosures">
      <div className="phone-mk-sec-top">
        <h2 className="phone-mk-sec-title">공시</h2>
        {radar !== null && (
          <span className="phone-mk-sec-meta">{formatCount(radar.items.length)}건</span>
        )}
      </div>

      <div className="phone-mk-pills" role="group" aria-label="공시 유형 필터">
        {DISCLOSURE_FILTERS.map((entry) => {
          const count = radar === null ? undefined : disclosureCountFor(radar.items, entry.id);
          return (
            <button
              key={entry.id}
              type="button"
              className="phone-mk-pill"
              aria-pressed={filter === entry.id}
              onClick={() => setFilter(entry.id)}
            >
              <span>{entry.label}</span>
              {count !== undefined && <span className="phone-mk-pill-count">{count}</span>}
            </button>
          );
        })}
      </div>

      <Loaded query={query} label="주요 공시" skeleton={{ shape: "card", minHeight: "var(--mk-skeleton-pro)" }}>
        {(card) => (
          <PartView part={card.disclosures} onRetry={() => void query.refetch()}>
            {(data) => {
              const visible = filterDisclosures(data.items, filter);
              if (visible.length === 0) {
                return (
                  <div className="phone-mk-disc-card">
                    <EmptyNote>해당 유형의 핵심 공시가 없습니다</EmptyNote>
                  </div>
                );
              }
              return (
                <div className="phone-mk-disc-card" role="group" aria-label="핵심 공시 목록">
                  {groupDisclosuresByDay(visible).map((day) => {
                    const label = formatReceiptDay(day.receiptDate, today);
                    return (
                      <div key={day.receiptDate}>
                        <p className="phone-mk-disc-day">
                          <span>{label}</span>
                          <span>{formatCount(day.items.length)}건</span>
                        </p>
                        <ul className="phone-mk-disc-ul">
                          {day.items.map((item) => (
                            <PhoneDisclosureRow key={`${item.code}-${item.receiptNo || item.reportName}`} item={item} />
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              );
            }}
          </PartView>
        )}
      </Loaded>
    </section>
  );
}

export function PhoneMarketBreadthTab({ enabled }: { readonly enabled: boolean }) {
  return (
    <>
      <PhoneBreadthBlock enabled={enabled} />
      <PhoneFeaturedBlock enabled={enabled} />
      <PhoneDisclosuresBlock enabled={enabled} />
    </>
  );
}
