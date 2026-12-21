import type { Market } from "../../api/generated/Market";
import { useMarketIndex, useMarketIndexBars, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { SnapshotBadge } from "./CardPart";
import { FuturesStatusTag, useFuturesIntraday } from "./FuturesStatusTag";
import { MARKET_LABEL } from "./derivedFormat";
import {
  formatContractMonthLabel,
  futuresNightSpark,
  futuresPriceSpark,
  latestFuturesFlow,
} from "./futuresModel";
import { barsOf } from "./indexBars";
import { sparkOf } from "./indexSpark";
import { formatEok, formatLevel, pointChangeOf, signedEok, signedPoints, signedRate, toneOf } from "./marketFormat";
import type { TopTarget } from "./topSelection";

const SPARK_WIDTH = 88;
const SPARK_HEIGHT = 36;
const BLANK = "\u00a0";
const MISSING = "—";

function IndexCard({
  market,
  selected,
  onSelect,
  enabled,
}: {
  market: Market;
  selected: boolean;
  onSelect: (market: Market) => void;
  enabled: boolean;
}) {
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

function FuturesCard({
  selected,
  onSelect,
  enabled,
}: {
  selected: boolean;
  onSelect: () => void;
  enabled: boolean;
}) {
  const { intraday, dayStatus, nightStatus, autoSession, waitingForNight, snapshotDay } = useFuturesIntraday(enabled);
  const night = autoSession.kind === "night" ? (intraday?.futuresNight ?? null) : null;
  const quote = night !== null ? night.quote : (intraday?.futuresQuote ?? null);
  const contractLabel = quote === null ? "" : formatContractMonthLabel(quote.contractMonth);
  const latestFlow = latestFuturesFlow(intraday?.points ?? []);
  const foreignEok = night === null ? latestFlow.foreignEok : null;
  const tone = quote === null ? "flat" : toneOf(quote.change);
  const subTone = night === null && foreignEok !== null ? toneOf(foreignEok) : undefined;
  const status = night !== null ? nightStatus : dayStatus;
  const spark =
    night !== null
      ? futuresNightSpark(night, SPARK_WIDTH, SPARK_HEIGHT)
      : intraday !== undefined && quote !== null
        ? futuresPriceSpark(intraday.day, intraday.points, quote.basePrice, SPARK_WIDTH, SPARK_HEIGHT)
        : null;
  const daySubText = foreignEok === null ? `외국인 ${MISSING}` : `외국인 ${signedEok(Math.round(foreignEok))}`;

  return (
    <button type="button" className="mk-icard" data-card-target="futures" aria-pressed={selected} onClick={onSelect}>
      <span className="mk-icard-name">
        코스피200 선물
        {contractLabel !== "" && <span className="mk-futures-tag" data-testid="futures-contract">{contractLabel}</span>}
        <FuturesStatusTag status={status} />
        {night === null && <SnapshotBadge day={snapshotDay} />}
      </span>
      <span className="mk-icard-body">
        <span className="mk-icard-value">
          <b className="mk-num" data-tone={tone} data-testid="futures-price">{quote === null ? MISSING : formatLevel(quote.price)}</b>
          <span className="mk-num" data-tone={tone} data-testid="futures-change">
            {quote === null ? MISSING : `${signedPoints(quote.change)} (${signedRate(quote.changeRate)})`}
          </span>
          <span
            className="mk-icard-sub mk-num"
            data-night-waiting={night === null && waitingForNight ? "true" : undefined}
            data-testid="futures-foreign"
          >
            {night !== null ? (
              nightStatus === "night" ? "야간 · 수급 없음" : "주간 08:45 개장"
            ) : (
              <>
                <span data-tone={subTone}>{daySubText}</span>
                {waitingForNight && " · 야간 대기"}
              </>
            )}
          </span>
        </span>
        {spark !== null && (
          <svg
            className="mk-icard-spark"
            viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
            width={SPARK_WIDTH}
            height={SPARK_HEIGHT}
            role="img"
            aria-label={night !== null ? "코스피200 선물 야간 가격선" : "코스피200 선물 주간 가격선"}
          >
            <line className="mk-lines-base" x1={0} x2={SPARK_WIDTH} y1={spark.baseY} y2={spark.baseY} />
            <path className="mk-line" data-line="level" data-tone={tone} d={spark.path} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
      </span>
    </button>
  );
}

export function IndexCards({
  target,
  onSelectTarget,
  enabled,
}: {
  target: TopTarget;
  onSelectTarget: (target: TopTarget) => void;
  enabled: boolean;
}) {
  const indexOn = useOverviewOn("index");
  const kospi = useMarketIndex("kospi", { enabled: enabled && indexOn }).data?.index;
  const kosdaq = useMarketIndex("kosdaq", { enabled: enabled && indexOn }).data?.index;
  const volatility = kospi?.status === "ok" ? kospi.value.volatility : null;
  return (
    <div className="mk-icards" role="group" aria-label="지수 카드">
      <IndexCard market="kospi" selected={target === "kospi"} onSelect={onSelectTarget} enabled={enabled} />
      <IndexCard market="kosdaq" selected={target === "kosdaq"} onSelect={onSelectTarget} enabled={enabled} />
      <FuturesCard selected={target === "futures"} onSelect={() => onSelectTarget("futures")} enabled={enabled} />
      <div className="mk-icard" data-plain="" data-cell="vkospi">
        <span className="mk-icard-name">VKOSPI</span>
        <span className="mk-icard-value">
          <b className="mk-num">{volatility === null || volatility === undefined ? MISSING : formatLevel(volatility.level)}</b>
          <span className="mk-num" data-tone={volatility === null || volatility === undefined ? "flat" : toneOf(volatility.changeRate)}>
            {volatility === null || volatility === undefined ? "변동성 지수" : signedRate(volatility.changeRate)}
          </span>
        </span>
      </div>
      <div className="mk-icard" data-plain="" data-cell="value">
        <span className="mk-icard-name">거래대금</span>
        <span className="mk-icard-value">
          <b className="mk-num">{kospi?.status === "ok" ? formatEok(kospi.value.tradeValueEok) : MISSING}</b>
          <span className="mk-num">{kosdaq?.status === "ok" ? `코스닥 ${formatEok(kosdaq.value.tradeValueEok)}` : BLANK}</span>
        </span>
      </div>
    </div>
  );
}
