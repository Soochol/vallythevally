import { useRef, useState } from "react";
import type { MarketNetLeaderRow } from "../../api/generated/MarketNetLeaderRow";
import type { RankingInvestor } from "../../api/generated/RankingInvestor";
import { usePublicMode } from "../../api/serverMode";
import { useMarketNetLeaders } from "../../session/marketOverview";
import { useMarketSource } from "../../stores/kiwoomLink";
import { SymbolMark } from "../list/SymbolMark";
import { useSendSymbol } from "../pages/sendSymbol";
import { feedBrokerOf } from "../status/marketFeed";
import { EmptyNote, FeedUnavailable, Loaded } from "./CardPart";
import { MarketSection, SectionPills, type PillOption } from "./MarketSection";
import { MARKET_SECTIONS } from "./marketSections";
import { signedEok, signedRate, toneOf } from "./marketFormat";
import { MARKET_LABEL } from "./derivedFormat";
import { MARKETS } from "./marketUrlState";
import { useInView } from "./useInView";

const SECTION = MARKET_SECTIONS[1];
const LEADERS_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-leaders)" } as const;

const INVESTORS: readonly PillOption<RankingInvestor>[] = [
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

const SIDES = [
  { side: "netBuy", label: "순매수" },
  { side: "netSell", label: "순매도" },
] as const;

function LeaderRow({ rank, row }: { rank: number; row: MarketNetLeaderRow }) {
  const send = useSendSymbol();
  return (
    <li>
      <button type="button" className="mk-rank-row" data-code={row.code} onClick={() => send({ code: row.code, name: row.name })}>
        <span className="mk-rank-no mk-num">{rank}</span>
        <SymbolMark code={row.code} name={row.name} />
        <span className="mk-rank-name">
          <b>{row.name}</b>
        </span>
        <span className="mk-rank-value mk-num">
          <b data-tone={toneOf(row.netEok)}>{signedEok(row.netEok)}</b>
          <small data-tone={row.changeRate === null ? undefined : toneOf(row.changeRate)}>{row.changeRate === null ? "—" : signedRate(row.changeRate)}</small>
        </span>
      </button>
    </li>
  );
}

export function LeadersSection({ enabled }: { enabled: boolean }) {
  const [investor, setInvestor] = useState<RankingInvestor>("foreign");
  const publicMode = usePublicMode();
  const source = useMarketSource();
  const supported = publicMode || feedBrokerOf(source) !== "kis";
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef);
  const query = useMarketNetLeaders(investor, { enabled: enabled && inView && supported });
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} pills={<SectionPills label="주체 고르기" value={investor} options={INVESTORS} onChange={setInvestor} />}>
      {!supported ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="순매수 상위 종목" skeleton={LEADERS_SKELETON}>
          {(card) => (
            <div className="mk-quad" data-testid="net-leaders">
              {MARKETS.flatMap((market) =>
                SIDES.map(({ side, label }) => {
                  const rows = card[market][side];
                  return (
                    <section key={`${market}-${side}`} className="mk-quad-col" data-market={market} data-side={side} aria-label={`${MARKET_LABEL[market]} ${label}`}>
                      <h3>{MARKET_LABEL[market]} {label}</h3>
                      {rows.length === 0 ? <EmptyNote>종목이 없습니다</EmptyNote> : <ol className="mk-rank-list">{rows.slice(0, 5).map((row, index) => <LeaderRow key={row.code} rank={index + 1} row={row} />)}</ol>}
                    </section>
                  );
                }),
              )}
            </div>
          )}
        </Loaded>
      )}
    </MarketSection>
  );
}
