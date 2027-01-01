import { useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { NetLeaderInvestor } from "../../api/generated/NetLeaderInvestor";
import type { NetLeaderPeriod } from "../../api/generated/NetLeaderPeriod";
import { topic } from "../../lib/josa";
import { SlidingPlate } from "../overlay/PagePlate";
import { EmptyState } from "../overlay/State";
import { Segmented } from "../ui/Segmented";
import { EmptyNote, FeedUnavailable, Loaded } from "./CardPart";
import { MARKET_LABEL } from "./derivedFormat";
import { InvestorAmount } from "./InvestorAmount";
import { LeaderList, reachOf } from "./LeaderRows";
import { formatEok } from "./marketFormat";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { MARKETS } from "./marketUrlState";
import { emptyLeadersNote, investorLabel, isNetLeadersWaiting, type LeaderSides, leaderSides, NET_LEADER_INVESTORS, NET_LEADER_PERIODS, NET_LEADERS_WAITING_TITLE } from "./netLeadersView";
import { type AmountOf, useInvestorAmounts } from "./useInvestorAmounts";
import { useInView } from "./useInView";
import { useNetLeaders } from "./useNetLeaders";
import "./investors.css";

const SECTION = sectionOf("leaders");
const LEADERS_SKELETON = { shape: "card", minHeight: "var(--iv-table-h)" } as const;
const LEADERS_LABEL = "순매수 상위 종목";

function storyOf(investor: NetLeaderInvestor, period: NetLeaderPeriod, kospiEok: number | null): string | null {
  const amount = Math.round(kospiEok ?? 0);
  if (amount === 0) return null;
  const span = period === "1" ? "" : `최근 ${period}거래일 동안 `;
  return `${topic(investorLabel(investor))} ${span}코스피에서 ${formatEok(Math.abs(amount))} 원어치를 ${amount < 0 ? "팔았습니다" : "샀습니다"}`;
}

function InvestorPicker({ investor, amountOf, onPick }: { investor: NetLeaderInvestor; amountOf: AmountOf; onPick: (investor: NetLeaderInvestor) => void }) {
  return (
    <div className="iv-picks" role="group" aria-label="주체 고르기">
      <SlidingPlate soft />
      {NET_LEADER_INVESTORS.map(({ value, label }) => (
        <button key={value} type="button" className="iv-whole" data-line={value} aria-pressed={investor === value} onClick={() => onPick(value)}>
          <span className="iv-whole-name">{label}</span>
          <InvestorAmount value={amountOf(value)} />
        </button>
      ))}
    </div>
  );
}

function LeaderMarket({ market, sides, amount, rated }: { market: Market; sides: LeaderSides; amount: number | null; rated: boolean }) {
  const reach = reachOf(sides);
  return (
    <section className="iv-market" data-market={market} aria-label={`${MARKET_LABEL[market]} 매매 종목`}>
      <h3 className="page-part-title">
        {MARKET_LABEL[market]}
        {amount !== null && <InvestorAmount value={amount} />}
      </h3>
      {sides.bought.length + sides.sold.length === 0 ? (
        <EmptyNote>{emptyLeadersNote(amount)}</EmptyNote>
      ) : (
        <div className="iv-both">
          <LeaderList side="buy" sides={sides} reach={reach} rated={rated} />
          <LeaderList side="sell" sides={sides} reach={reach} rated={rated} />
        </div>
      )}
    </section>
  );
}

export function InvestorsSection({ enabled }: { enabled: boolean }) {
  const sectionRef = useRef<HTMLElement>(null);
  const shown = useInView(sectionRef) && enabled;
  const [period, setPeriod] = useState<NetLeaderPeriod>("1");
  const { investor, setInvestor, supported, query, session } = useNetLeaders(shown, period);
  const amounts = useInvestorAmounts(period, enabled);
  const waiting = query.data !== undefined && isNetLeadersWaiting(query.data, session);

  const body = () => {
    if (!supported) return <FeedUnavailable />;
    if (waiting) return <EmptyState kind="waiting" title={NET_LEADERS_WAITING_TITLE} />;
    return (
      <Loaded query={query} label={LEADERS_LABEL} skeleton={LEADERS_SKELETON}>
        {(card) => (
          <div className="iv-markets">
            {MARKETS.map((market) => <LeaderMarket key={market} market={market} sides={leaderSides(card, market)} amount={amounts[market](investor)} rated={period === "1"} />)}
          </div>
        )}
      </Loaded>
    );
  };

  return (
    <MarketSection
      section={SECTION}
      sectionRef={sectionRef}
      headline={supported && !waiting ? storyOf(investor, period, amounts.kospi(investor)) : null}
      actions={supported ? <Segmented<NetLeaderPeriod> label="매매 기간" mode="pressed" size="sm" value={period} options={NET_LEADER_PERIODS} onChange={setPeriod} /> : undefined}
    >
      {supported && <InvestorPicker investor={investor} amountOf={amounts.both} onPick={setInvestor} />}
      <div data-testid="net-leaders">{body()}</div>
    </MarketSection>
  );
}
