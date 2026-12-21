import { useMemo, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketNetLeaderRow } from "../../api/generated/MarketNetLeaderRow";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { RankingInvestor } from "../../api/generated/RankingInvestor";
import { usePublicMode } from "../../api/serverMode";
import { useMarketCredit, useMarketNetLeaders, useMarketTurnover } from "../../session/marketOverview";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useSendSymbol } from "../pages/sendSymbol";
import { feedBrokerOf, useOverviewOn } from "../status/marketFeed";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { ErrorState } from "../overlay/State";
import { EmptyNote, FeedUnavailable, Loaded } from "./CardPart";
import { creditChart } from "./cumulativeLines";
import { MARKET_LABEL } from "./derivedFormat";
import { averageEok, PERIOD_LABEL, turnoverPeriodOf, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { FlowPlot, type FlowHover } from "./FlowPlot";
import { formatEok, signedEok, toneOf } from "./marketFormat";

const MISSING = "—";

const SPOT_SWITCH_OPTIONS: readonly SegmentedOption<Market>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const LEADER_INVESTORS: readonly { readonly value: RankingInvestor; readonly label: string }[] = [
  { value: "foreign", label: "외국인" },
  { value: "institution", label: "기관계" },
  { value: "financialInvestment", label: "금융투자" },
  { value: "investmentTrust", label: "투신" },
  { value: "pensionFund", label: "연기금등" },
  { value: "insurance", label: "보험" },
  { value: "bank", label: "은행" },
  { value: "otherFinancial", label: "기타금융" },
  { value: "state", label: "국가" },
];

export function PhoneLeadersBlock({
  spotMarket,
  showSpotSwitch,
  onSpotMarketChange,
  enabled,
}: {
  readonly spotMarket: Market;
  readonly showSpotSwitch: boolean;
  readonly onSpotMarketChange: (next: Market) => void;
  readonly enabled: boolean;
}) {
  const [investor, setInvestor] = useState<RankingInvestor>("foreign");
  const publicMode = usePublicMode();
  const source = useMarketSource();
  const supported = publicMode || feedBrokerOf(source) !== "kis";
  const query = useMarketNetLeaders(investor, { enabled: enabled && supported });
  const send = useSendSymbol();

  const renderCell = (row: MarketNetLeaderRow | undefined) => {
    if (row === undefined) return <span className="phone-mk-leader-empty" aria-hidden="true" />;
    return (
      <button
        type="button"
        className="phone-mk-leader-cell"
        data-code={row.code}
        onClick={() => send({ code: row.code, name: row.name })}
      >
        <span className="phone-mk-leader-name">{row.name}</span>
        <span className="phone-mk-leader-val" data-tone={toneOf(row.netEok)}>
          {signedEok(row.netEok)}
        </span>
      </button>
    );
  };

  return (
    <section className="phone-mk-sec" aria-label="순매수 상위 종목" data-testid="phone-net-leaders">
      <div className="phone-mk-sec-top">
        <h2 className="phone-mk-sec-title">순매수 상위 종목</h2>
        {showSpotSwitch ? (
          <Segmented
            label="순매수 상위 시장"
            mode="radio"
            size="sm"
            variant="plain"
            value={spotMarket}
            options={SPOT_SWITCH_OPTIONS}
            onChange={(next) => onSpotMarketChange(next)}
          />
        ) : (
          <span className="phone-mk-sec-meta">{MARKET_LABEL[spotMarket]} · 억 원</span>
        )}
      </div>

      <div className="phone-mk-pills" role="group" aria-label="주체 고르기">
        {LEADER_INVESTORS.map((item) => (
          <button
            key={item.value}
            type="button"
            className="phone-mk-pill"
            aria-pressed={investor === item.value}
            onClick={() => setInvestor(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {!supported ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="순매수 상위 종목" skeleton={{ shape: "card", minHeight: "var(--mk-skeleton-leaders)" }}>
          {(card) => {
            const buys = card[spotMarket].netBuy.slice(0, 5);
            const sells = card[spotMarket].netSell.slice(0, 5);
            const rowCount = Math.max(buys.length, sells.length);
            if (rowCount === 0) {
              return (
                <div className="phone-mk-leaders-card">
                  <EmptyNote>종목이 없습니다</EmptyNote>
                </div>
              );
            }
            return (
              <div className="phone-mk-leaders-card">
                <div className="phone-mk-leaders-cols">
                  <span>산 종목</span>
                  <span>판 종목</span>
                </div>
                <div className="phone-mk-leaders-rows">
                  {Array.from({ length: rowCount }, (_, idx) => (
                    <div key={idx} className="phone-mk-leaders-pair">
                      {renderCell(buys[idx])}
                      {renderCell(sells[idx])}
                    </div>
                  ))}
                </div>
              </div>
            );
          }}
        </Loaded>
      )}
    </section>
  );
}

export function PhoneTurnoverCreditBlock({
  period,
  unit,
  spotMarket,
  enabled,
}: {
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly spotMarket: Market;
  readonly enabled: boolean;
}) {
  const turnoverOn = useOverviewOn("turnover");
  const turnoverPeriod: MarketOverviewPeriod = turnoverPeriodOf(period);
  const kospiTurnover = useMarketTurnover("kospi", turnoverPeriod, { enabled: enabled && turnoverOn });
  const kosdaqTurnover = useMarketTurnover("kosdaq", turnoverPeriod, { enabled: enabled && turnoverOn });
  const kospiCredit = useMarketCredit("kospi", turnoverPeriod, { enabled });
  const kosdaqCredit = useMarketCredit("kosdaq", turnoverPeriod, { enabled });
  const [creditHover, setCreditHover] = useState<FlowHover | null>(null);

  const turnoverRows = useMemo(() => {
    const extract = (market: Market, query: typeof kospiTurnover) => {
      const days = query.data?.days.status === "ok" ? query.data.days.value : [];
      const latest = days.at(-1)?.tradeValueEok ?? null;
      const avg = days.length > 0 ? averageEok(days) : null;
      return { market, label: MARKET_LABEL[market], latest, avg };
    };
    return [extract("kospi", kospiTurnover), extract("kosdaq", kosdaqTurnover)];
  }, [kospiTurnover, kosdaqTurnover]);

  const maxTurnover = useMemo(() => {
    let peak = 1;
    for (const row of turnoverRows) {
      if (row.latest !== null && row.latest > peak) peak = row.latest;
      if (row.avg !== null && row.avg > peak) peak = row.avg;
    }
    return peak * 1.15;
  }, [turnoverRows]);

  const activeCreditQuery = spotMarket === "kospi" ? kospiCredit : kosdaqCredit;
  const activeCreditPlot = useMemo(
    () => (activeCreditQuery.data === undefined ? null : creditChart(activeCreditQuery.data.days, unit)),
    [activeCreditQuery.data, unit],
  );

  const creditSummary = useMemo(() => {
    const extract = (market: Market, query: typeof kospiCredit) => {
      const days = query.data?.days ?? [];
      const first = days[0];
      const latest = days.at(-1);
      return {
        market,
        label: MARKET_LABEL[market],
        balance: latest?.balanceEok ?? null,
        delta: first !== undefined && latest !== undefined ? latest.balanceEok - first.balanceEok : null,
      };
    };
    return [extract("kospi", kospiCredit), extract("kosdaq", kosdaqCredit)];
  }, [kospiCredit, kosdaqCredit]);

  return (
    <>
      <section className="phone-mk-sec" aria-label="거래대금" data-testid="phone-market-turnover">
        <div className="phone-mk-sec-top">
          <h2 className="phone-mk-sec-title">거래대금</h2>
          <span className="phone-mk-sec-meta">{PERIOD_LABEL[turnoverPeriod]} 평균 비교</span>
        </div>
        {!turnoverOn ? (
          <FeedUnavailable />
        ) : kospiTurnover.isError && kosdaqTurnover.isError ? (
          <div className="phone-mk-turnover-list">
            <ErrorState
              message="거래대금을 불러오지 못했습니다"
              retry={() => {
                void kospiTurnover.refetch();
                void kosdaqTurnover.refetch();
              }}
            />
          </div>
        ) : (
          <div className="phone-mk-turnover-list">
            {turnoverRows.map((row) => {
              const fillPct = row.latest === null ? 0 : Math.min(100, (row.latest / maxTurnover) * 100);
              const avgPct = row.avg === null ? null : Math.min(100, (row.avg / maxTurnover) * 100);
              return (
                <div key={row.market} className="phone-mk-turnover-row">
                  <span>{row.label}</span>
                  <span className="phone-mk-turnover-track" aria-hidden="true">
                    <i className="phone-mk-turnover-fill" style={{ width: `${fillPct}%` }} />
                    {avgPct !== null && <i className="phone-mk-turnover-avg" style={{ left: `${avgPct}%` }} />}
                  </span>
                  <span className="phone-mk-turnover-val">
                    <b>{row.latest === null ? MISSING : formatEok(Math.round(row.latest))}</b>
                    {row.avg !== null && <small>평균 {formatEok(Math.round(row.avg))}</small>}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="phone-mk-sec" aria-label="신용융자 잔고" data-testid="phone-market-credit">
        <div className="phone-mk-sec-top">
          <h2 className="phone-mk-sec-title">신용융자 잔고</h2>
          <span className="phone-mk-sec-meta">{MARKET_LABEL[spotMarket]} · {PERIOD_LABEL[turnoverPeriod]}</span>
        </div>
        <div className="phone-mk-credit-card">
          <div className="phone-mk-credit-summary">
            {creditSummary.map((entry) => (
              <div key={entry.market} className="phone-mk-credit-cell">
                <span className="phone-mk-credit-name">{entry.label}</span>
                <span className="phone-mk-credit-bal">
                  {entry.balance === null ? MISSING : formatEok(entry.balance)}
                </span>
                <span className="phone-mk-credit-delta" data-tone={entry.delta === null ? "flat" : toneOf(entry.delta)}>
                  {entry.delta === null ? MISSING : `${PERIOD_LABEL[turnoverPeriod]} ${signedEok(entry.delta)}`}
                </span>
              </div>
            ))}
          </div>
          {activeCreditPlot !== null && (
            <FlowPlot
              chart={activeCreditPlot}
              shown={["credit"]}
              label={`${MARKET_LABEL[spotMarket]} 신용융자 잔고`}
              seriesLabel="신용융자 잔고 증감"
              hover={creditHover}
              onHover={setCreditHover}
            />
          )}
        </div>
      </section>
    </>
  );
}
