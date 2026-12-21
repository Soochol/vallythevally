import type { Market } from "../../api/generated/Market";
import { useMarketFlow, useMarketIndex } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { FuturesStatusTag, useFuturesIntraday } from "./FuturesStatusTag";
import { breadthShares, formatOptionalCount } from "./breadth";
import type { FlowFigures } from "./flowFigures";
import {
  formatLedgerCoverage,
  formatSignedContracts,
  latestFuturesFlow,
  sumFuturesPeriodFlow,
} from "./futuresModel";
import { formatCount, formatEok, signedEok, signedPoints, toneOf } from "./marketFormat";
import { effectiveFuturesSession, type TopSelection } from "./topSelection";

const MISSING = "—";

function Stat({ id, label, value, tone }: { id: string; label: string; value: string; tone?: "up" | "down" | "flat" }) {
  return (
    <div data-stat={id}>
      <small>{label}</small>
      <b className="mk-num" data-tone={tone}>{value}</b>
    </div>
  );
}

function FlowStat({ id, label, value }: { id: string; label: string; value: number | null }) {
  return value === null ? <Stat id={id} label={label} value={MISSING} /> : <Stat id={id} label={label} value={signedEok(Math.round(value))} tone={toneOf(value)} />;
}

function FuturesFlowStat({ id, label, eok, contracts }: { id: string; label: string; eok: number | null; contracts: number | null }) {
  return (
    <div data-stat={id}>
      <small>{label}</small>
      <b className="mk-num" data-tone={eok === null ? undefined : toneOf(eok)}>
        {eok === null ? MISSING : signedEok(Math.round(eok))}
      </b>
      {contracts !== null && <span className="mk-stat-sub mk-num">{formatSignedContracts(contracts)}</span>}
    </div>
  );
}

function SpotStatus({ market, figures, enabled }: { market: Market; figures: FlowFigures | null; enabled: boolean }) {
  const indexOn = useOverviewOn("index");
  const part = useMarketIndex(market, { enabled: enabled && indexOn }).data?.index;
  const index = part?.status === "ok" ? part.value : null;
  const breadth = index?.breadth ?? null;
  const shares = breadth === null ? null : breadthShares(breadth);
  const figure = (key: keyof FlowFigures) => figures?.[key] ?? null;
  return (
    <aside className="mk-status" aria-label="시장 현황" data-testid="market-status">
      <h3>시장 현황</h3>
      <div className="mk-st3">
        <Stat id="rising" label="상승" value={formatOptionalCount(breadth?.rising ?? null)} tone="up" />
        <Stat id="flat" label="보합" value={formatOptionalCount(breadth?.flat ?? null)} />
        <Stat id="falling" label="하락" value={formatOptionalCount(breadth?.falling ?? null)} tone="down" />
      </div>
      <div className="mk-breadth-ratio" role="img" aria-label="상승 보합 하락 비율">
        {shares !== null && (
          <>
            <i data-side="up" style={{ width: `${shares.up}%` }} />
            <i data-side="flat" style={{ width: `${shares.flat}%` }} />
            <i data-side="down" style={{ width: `${shares.down}%` }} />
          </>
        )}
      </div>
      <div className="mk-st3">
        <FlowStat id="foreign" label="외국인" value={figure("foreign")} />
        <FlowStat id="institution" label="기관계" value={figure("institution")} />
        <FlowStat id="individual" label="개인" value={figure("individual")} />
      </div>
      <div className="mk-st3">
        <FlowStat id="program" label="프로그램" value={figure("program")} />
        <FlowStat id="futuresForeign" label="선물 외국인" value={figure("futuresForeign")} />
        <FlowStat id="futuresInstitution" label="선물 기관" value={figure("futuresInstitution")} />
      </div>
      <div className="mk-st3">
        <Stat id="tradeValue" label="거래대금" value={index === null ? MISSING : formatEok(index.tradeValueEok)} />
        <Stat id="upperLimit" label="상한가" value={formatOptionalCount(breadth?.upperLimit ?? null)} tone="up" />
        <Stat id="lowerLimit" label="하한가" value={formatOptionalCount(breadth?.lowerLimit ?? null)} tone="down" />
      </div>
    </aside>
  );
}

function FuturesStatus({ selection, enabled }: { selection: TopSelection; enabled: boolean }) {
  const period = selection.futuresPeriod;
  const isToday = period === "today";
  const flowOn = useOverviewOn("flow");
  const { intraday, dayStatus, nightStatus, autoSession } = useFuturesIntraday(enabled, enabled && isToday);
  const viewedSession = effectiveFuturesSession(selection.futuresSessionOverride, autoSession);
  const isNightToday = isToday && viewedSession === "night";
  const periodFlowData = useMarketFlow("kospi", isToday ? "20" : period, { enabled: enabled && flowOn && !isToday }).data;
  const periodFlow = !isToday && periodFlowData?.period === period ? periodFlowData : undefined;
  const quote = isNightToday ? (intraday?.futuresNight?.quote ?? null) : (intraday?.futuresQuote ?? null);
  const futuresPart = periodFlow?.futures;
  const snapshot = isToday
    ? latestFuturesFlow(intraday?.points ?? [])
    : futuresPart?.status === "ok"
      ? sumFuturesPeriodFlow(futuresPart.value.days)
      : latestFuturesFlow([]);
  const coverageText =
    !isToday && futuresPart?.status === "ok" ? formatLedgerCoverage(futuresPart.value.coverageDays, period) : null;

  return (
    <aside className="mk-status" aria-label="선물 현황" data-testid="market-status">
      <div className="mk-status-head">
        <h3>선물 현황</h3>
        {isToday ? (
          <FuturesStatusTag status={isNightToday ? nightStatus : dayStatus} />
        ) : (
          coverageText !== null && (
            <span className="mk-futures-tag mk-num" data-testid="futures-status-coverage">{coverageText}</span>
          )
        )}
      </div>
      {isNightToday ? (
        <div className="mk-status-no-flow" data-testid="futures-status-no-flow">야간 수급 없음</div>
      ) : (
        <div className="mk-st3">
          <FuturesFlowStat id="futuresForeign" label="외국인" eok={snapshot.foreignEok} contracts={snapshot.foreignContracts} />
          <FuturesFlowStat id="futuresInstitution" label="기관" eok={snapshot.institutionEok} contracts={snapshot.institutionContracts} />
          <FuturesFlowStat id="futuresIndividual" label="개인" eok={snapshot.individualEok} contracts={snapshot.individualContracts} />
        </div>
      )}
      <div className="mk-st3">
        <Stat
          id="basis"
          label="베이시스"
          value={isNightToday || quote?.basis === undefined ? MISSING : signedPoints(quote.basis)}
          tone={isNightToday || quote?.basis === undefined ? undefined : toneOf(quote.basis)}
        />
        <Stat
          id="openInterest"
          label="미결제약정"
          value={quote?.openInterest === undefined ? MISSING : formatCount(quote.openInterest)}
        />
        <Stat
          id="volume"
          label="거래량"
          value={quote?.volume === undefined ? MISSING : formatCount(quote.volume)}
        />
      </div>
    </aside>
  );
}

export function MarketStatus({ selection, figures, enabled }: { selection: TopSelection; figures: FlowFigures | null; enabled: boolean }) {
  if (selection.target === "futures") {
    return <FuturesStatus selection={selection} enabled={enabled} />;
  }
  return <SpotStatus market={selection.market} figures={figures} enabled={enabled} />;
}
