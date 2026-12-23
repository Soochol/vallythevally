import type { Ref } from "react";
import type { Bar } from "../../../api/generated/Bar";
import type { Market } from "../../../api/generated/Market";
import { useUsIndexFutures } from "../../../api/usIndexFutures";
import { kstIsoDate } from "../../../lib/kst";
import { useMarketIndex, useMarketIndexBars, useMarketIntraday } from "../../../session/marketOverview";
import { useAccountStore } from "../../../stores/account";
import { buildFuturesTickerItems, FUTURES_GROUP_NOTE } from "../../status/indexTicker";
import { useOverviewOn } from "../../status/marketFeed";
import { MARKET_LABEL } from "../derivedFormat";
import { barsOf } from "../indexBars";
import { formatLevel, pointChangeOf, signedPoints, signedRate, toneOf } from "../marketFormat";
import { MARKETS } from "../marketUrlState";

const SPARK_WIDTH = 200;
const SPARK_HEIGHT = 44;
const SPARK_PAD = 2;

function lastDayBars(bars: readonly Bar[]): readonly Bar[] {
  const last = bars.at(-1);
  if (last === undefined) return [];
  const day = kstIsoDate(last.t);
  return bars.filter((bar) => kstIsoDate(bar.t) === day);
}

function IndexSpark({ bars, base }: { bars: readonly Bar[]; base: number }) {
  if (bars.length < 2) return <svg className="rv-spark" viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} aria-hidden="true" />;
  const closes = bars.map((bar) => bar.c);
  const low = Math.min(base, ...closes);
  const high = Math.max(base, ...closes);
  const y = (value: number) => SPARK_PAD + ((high - value) / Math.max(high - low, Number.EPSILON)) * (SPARK_HEIGHT - SPARK_PAD * 2);
  const line = closes.map((close, index) => `${index === 0 ? "M" : "L"}${((index / (closes.length - 1)) * SPARK_WIDTH).toFixed(1)} ${y(close).toFixed(1)}`).join("");
  return (
    <svg className="rv-spark" viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} preserveAspectRatio="none" data-tone={toneOf(closes.at(-1)! - base)} aria-hidden="true">
      <line x1={0} x2={SPARK_WIDTH} y1={y(base)} y2={y(base)} vectorEffect="non-scaling-stroke" />
      <path d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function MarketButton({ market, selected, onSelect, enabled }: { market: Market; selected: boolean; onSelect: (market: Market) => void; enabled: boolean }) {
  const part = useMarketIndex(market, { enabled }).data?.index;
  const bars = useMarketIndexBars(market, "1m", { enabled }).data;
  const index = part?.status === "ok" ? part.value : null;
  const change = index === null ? null : pointChangeOf(index.level, index.changeRate);
  return (
    <button type="button" className="rv-market" data-market={market} aria-pressed={selected} onClick={() => onSelect(market)}>
      <span className="rv-market-name">{MARKET_LABEL[market]}</span>
      <b className="rv-market-level mk-num">{index === null ? "—" : formatLevel(index.level)}</b>
      <span className="rv-market-change mk-num" data-tone={index === null ? undefined : toneOf(index.changeRate)}>
        {index === null || change === null ? "—" : `${signedPoints(change)} (${signedRate(index.changeRate)})`}
      </span>
      <IndexSpark bars={lastDayBars(barsOf(bars))} base={index === null || change === null ? 0 : index.level - change} />
    </button>
  );
}

function SideRow({ label, levelText, rateText, tone }: { label: string; levelText: string; rateText: string; tone: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className="mk-num">
        <b>{levelText}</b>
        <span data-tone={tone}>{rateText}</span>
      </dd>
    </div>
  );
}

function SideQuote({ label, level, changeRate }: { label: string; level: number; changeRate: number }) {
  return <SideRow label={label} levelText={formatLevel(level)} rateText={signedRate(changeRate)} tone={toneOf(changeRate)} />;
}

function UsFutures() {
  const items = buildFuturesTickerItems(useUsIndexFutures().data?.items ?? []);
  if (items.length === 0) return null;
  return (
    <>
      <p className="rv-side-note">
        {FUTURES_GROUP_NOTE.lead} <small>{FUTURES_GROUP_NOTE.trail}</small>
      </p>
      <dl className="rv-side" data-testid="us-futures">
        {items.map((item) => <SideRow key={item.id} label={item.label} levelText={item.priceText} rateText={item.rateText ?? "—"} tone={item.tone} />)}
      </dl>
    </>
  );
}

export function MarketPicker({ market, onSelect, groupRef, enabled }: { market: Market; onSelect: (market: Market) => void; groupRef: Ref<HTMLElement>; enabled: boolean }) {
  const indexOn = useOverviewOn("index") && enabled;
  const signedOut = useAccountStore((s) => s.status?.state === "signed_out");
  const intradayOn = useOverviewOn("intradayFlow") && enabled && !signedOut;
  const intraday = useMarketIntraday("kospi", { enabled: intradayOn }).data;
  const kospi = useMarketIndex("kospi", { enabled: indexOn }).data?.index;
  const volatility = kospi?.status === "ok" ? kospi.value.volatility : null;
  const futures = intraday?.futuresQuote;
  const night = intraday?.futuresNight?.quote;
  return (
    <section ref={groupRef} className="rv-markets" aria-label="시장 고르기">
      {MARKETS.map((id) => <MarketButton key={id} market={id} selected={id === market} onSelect={onSelect} enabled={indexOn} />)}
      <div className="rv-sides">
        <dl className="rv-side">
          {futures !== undefined && <SideQuote label="코스피200 선물" level={futures.price} changeRate={futures.changeRate} />}
          {night !== undefined && <SideQuote label="야간 선물" level={night.price} changeRate={night.changeRate} />}
          {volatility !== null && <SideQuote label="VKOSPI" level={volatility.level} changeRate={volatility.changeRate} />}
        </dl>
        <UsFutures />
      </div>
    </section>
  );
}
