import type { Market } from "../../api/generated/Market";
import { useMarketIndex, useMarketIndexBars, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { SnapshotBadge } from "./CardPart";
import { MARKET_LABEL } from "./derivedFormat";
import { barsOf } from "./indexBars";
import { sparkOf } from "./indexSpark";
import { formatEok, formatLevel, pointChangeOf, signedPoints, signedRate, toneOf } from "./marketFormat";

const SPARK_WIDTH = 88;
const SPARK_HEIGHT = 36;
const BLANK = "\u00a0";

function IndexCard({ market, selected, onSelect, enabled }: { market: Market; selected: boolean; onSelect: (market: Market) => void; enabled: boolean }) {
  const indexOn = useOverviewOn("index");
  const flowOn = useOverviewOn("intradayFlow");
  const query = useMarketIndex(market, { enabled: enabled && indexOn });
  const snapshotDay = useMarketIntraday(market, { enabled: enabled && flowOn }).data?.snapshotDay;
  const bars = useMarketIndexBars(market, "1m", { enabled: enabled && indexOn });
  const part = query.data?.index;
  const index = part?.status === "ok" ? part.value : null;
  const change = index === null ? null : pointChangeOf(index.level, index.changeRate);
  const tone = index === null ? "flat" : toneOf(index.changeRate);
  const spark = index === null || change === null ? null : sparkOf(barsOf(bars.data), snapshotDay, index.level - change, SPARK_WIDTH, SPARK_HEIGHT);
  return (
    <button type="button" className="mk-icard" data-market={market} aria-pressed={selected} onClick={() => onSelect(market)}>
      <span className="mk-icard-name">
        {MARKET_LABEL[market]}
        {index?.basis === "nxtPreMarket" && <span className="mk-premarket-tag">NXT 장전</span>}
        <SnapshotBadge day={snapshotDay} />
      </span>
      <span className="mk-icard-body">
        <span className="mk-icard-value">
          <b className="mk-num" data-tone={tone} data-testid="index-level">{index === null ? BLANK : formatLevel(index.level)}</b>
          <span className="mk-num" data-tone={tone}>{index === null || change === null ? BLANK : `${signedPoints(change)} (${signedRate(index.changeRate)})`}</span>
        </span>
        {spark !== null && (
          <svg className="mk-icard-spark" viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} width={SPARK_WIDTH} height={SPARK_HEIGHT} role="img" aria-label={`${MARKET_LABEL[market]} 오늘 지수 선`}>
            <line className="mk-lines-base" x1={0} x2={SPARK_WIDTH} y1={spark.baseY} y2={spark.baseY} />
            <path className="mk-line" data-line="level" data-tone={tone} d={spark.path} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
      </span>
    </button>
  );
}

export function IndexCards({ market, onSelect, enabled }: { market: Market; onSelect: (market: Market) => void; enabled: boolean }) {
  const indexOn = useOverviewOn("index");
  const kospi = useMarketIndex("kospi", { enabled: enabled && indexOn }).data?.index;
  const kosdaq = useMarketIndex("kosdaq", { enabled: enabled && indexOn }).data?.index;
  const volatility = kospi?.status === "ok" ? kospi.value.volatility : null;
  return (
    <div className="mk-icards" role="group" aria-label="지수 카드">
      <IndexCard market="kospi" selected={market === "kospi"} onSelect={onSelect} enabled={enabled} />
      <IndexCard market="kosdaq" selected={market === "kosdaq"} onSelect={onSelect} enabled={enabled} />
      <div className="mk-icard" data-plain="" data-cell="vkospi">
        <span className="mk-icard-name">VKOSPI</span>
        <span className="mk-icard-value">
          <b className="mk-num">{volatility === null || volatility === undefined ? "—" : formatLevel(volatility.level)}</b>
          <span className="mk-num" data-tone={volatility === null || volatility === undefined ? "flat" : toneOf(volatility.changeRate)}>
            {volatility === null || volatility === undefined ? "변동성 지수" : signedRate(volatility.changeRate)}
          </span>
        </span>
      </div>
      <div className="mk-icard" data-plain="" data-cell="value">
        <span className="mk-icard-name">거래대금</span>
        <span className="mk-icard-value">
          <b className="mk-num">{kospi?.status === "ok" ? formatEok(kospi.value.tradeValueEok) : "—"}</b>
          <span className="mk-num">{kosdaq?.status === "ok" ? `코스닥 ${formatEok(kosdaq.value.tradeValueEok)}` : BLANK}</span>
        </span>
      </div>
    </div>
  );
}
