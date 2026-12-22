import { useRef } from "react";
import type { MarketNetLeaderRow } from "../../api/generated/MarketNetLeaderRow";
import { SymbolMark } from "../list/SymbolMark";
import { EmptyState } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { EmptyNote, FeedUnavailable, Loaded } from "./CardPart";
import { MarketSection, SectionPills } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { signedEok, signedRate, toneOf } from "./marketFormat";
import { MARKET_LABEL } from "./derivedFormat";
import { MARKETS } from "./marketUrlState";
import { isNetLeadersWaiting, NET_LEADER_INVESTORS, NET_LEADERS_WAITING_TITLE } from "./netLeadersView";
import { useInView } from "./useInView";
import { useNetLeaders } from "./useNetLeaders";

const SECTION = sectionOf("leaders");
const LEADERS_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-leaders)" } as const;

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
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef);
  const { investor, setInvestor, supported, query, session } = useNetLeaders(enabled && inView);
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} pills={<SectionPills label="주체 고르기" value={investor} options={NET_LEADER_INVESTORS} onChange={setInvestor} />}>
      {!supported ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="순매수 상위 종목" skeleton={LEADERS_SKELETON}>
          {(card) =>
            isNetLeadersWaiting(card, session) ? (
              <div className="mk-leaders-waiting" data-testid="net-leaders">
                <EmptyState kind="waiting" title={NET_LEADERS_WAITING_TITLE} />
              </div>
            ) : (
              <div className="mk-quad" data-testid="net-leaders">
                {MARKETS.flatMap((market) =>
                  SIDES.map(({ side, label }) => {
                    const rows = card[market][side];
                    return (
                      <section key={`${market}-${side}`} className="mk-quad-col" data-market={market} data-side={side} aria-label={`${MARKET_LABEL[market]} ${label}`}>
                        <h3 className="page-part-title">{MARKET_LABEL[market]} {label}</h3>
                        {rows.length === 0 ? <EmptyNote>종목이 없습니다</EmptyNote> : <ol className="mk-rank-list">{rows.slice(0, 5).map((row, index) => <LeaderRow key={row.code} rank={index + 1} row={row} />)}</ol>}
                      </section>
                    );
                  }),
                )}
              </div>
            )
          }
        </Loaded>
      )}
    </MarketSection>
  );
}
