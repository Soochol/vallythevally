import { Fragment, type Ref, useMemo, useState } from "react";
import type { Market } from "../../../api/generated/Market";
import type { MarketOverviewSectorsCard } from "../../../api/generated/MarketOverviewSectorsCard";
import { useMarketIndex, useMarketSectors } from "../../../session/marketOverview";
import { useOverviewOn } from "../../status/marketFeed";
import { CardError, EmptyNote, FeedMark, FeedUnavailable, Loaded } from "../CardPart";
import { MARKET_LABEL } from "../derivedFormat";
import { MarketSection } from "../MarketSection";
import { sectionOf } from "../marketSections";
import { SectorRankTable } from "../SectorRankTable";
import { MarketPicker } from "./MarketPicker";
import { RiverPlot } from "./RiverPlot";
import { RIVER_INVESTOR_LABEL, riverSectorsOf, turnoverOf, withOther, type InvestorAmounts, type RiverInvestor, type RiverSector } from "./riverModel";
import { subject } from "../../../lib/josa";
import { headlineOf, joined, leadOf } from "./riverStory";
import type { LeadRef } from "./useRiverArrival";
import "./river.css";

const SECTION = sectionOf("river");
const RIVER_SKELETON = { shape: "chart", minHeight: "var(--rv-height)" } as const;
const NO_SECTORS: readonly RiverSector[] = [];

const sumOf = (sectors: readonly RiverSector[]): InvestorAmounts =>
  withOther(
    sectors.reduce((sum, sector) => sum + sector.net.foreign, 0),
    sectors.reduce((sum, sector) => sum + sector.net.institution, 0),
    sectors.reduce((sum, sector) => sum + sector.net.individual, 0),
  );

const sectorsOfCard = (card: MarketOverviewSectorsCard | undefined): readonly RiverSector[] =>
  card?.sectors.status === "ok" && card.flows.status === "ok" ? riverSectorsOf(card.sectors.value, card.flows.value) : NO_SECTORS;

function InvestorWord({ investor, withParticle }: { investor: RiverInvestor; withParticle: (word: string) => string }) {
  const label = RIVER_INVESTOR_LABEL[investor];
  return (
    <>
      <mark className="rv-mark" data-investor={investor}>{label}</mark>
      {withParticle(label).slice(label.length)}
    </>
  );
}

function RiverHeadline({ market, total, sectors }: { market: Market; total: InvestorAmounts; sectors: readonly RiverSector[] }) {
  const headline = headlineOf(total);
  if (headline === null) return <h2 className="rv-headline">{MARKET_LABEL[market]} 투자자별 돈의 흐름</h2>;
  const lead = leadOf(MARKET_LABEL[market], headline.buyers[0], sectors);
  return (
    <>
      <h2 className="rv-headline" data-testid="river-headline">
        <InvestorWord investor={headline.seller} withParticle={subject} /> 판 {headline.soldText}를
        <br />
        {headline.buyers.map((buyer, index) => (
          <Fragment key={buyer}>
            <InvestorWord investor={buyer} withParticle={index === headline.buyers.length - 1 ? subject : joined} />{" "}
          </Fragment>
        ))}
        {headline.boughtNearlyAll ? "받았습니다" : "가장 많이 받았습니다"}
      </h2>
      {lead !== null && <p className="rv-lead">{lead}</p>}
    </>
  );
}

export function RiverSection({ marketsRef, leadRef, onPickSector, enabled }: { marketsRef: Ref<HTMLElement>; leadRef?: LeadRef; onPickSector: (code: string) => void; enabled: boolean }) {
  const [market, setMarket] = useState<Market>("kospi");
  const [tableShown, setTableShown] = useState(false);
  const on = useOverviewOn("sectors");
  const indexOn = useOverviewOn("index");
  const query = useMarketSectors(market, { enabled: enabled && on });
  const investors = useMarketIndex(market, { enabled: enabled && indexOn }).data?.investors;
  const sectors = useMemo(() => sectorsOfCard(query.data?.context.market === market ? query.data : undefined), [query.data, market]);
  const total = useMemo<InvestorAmounts>(() => {
    if (investors?.status !== "ok" || investors.value === null) return sumOf(sectors);
    return withOther(Number(investors.value.foreignEok), Number(investors.value.institutionEok), Number(investors.value.individualEok));
  }, [investors, sectors]);

  return (
    <MarketSection section={SECTION}>
      <div className="rv-hero">
        <div className="rv-story">
          <RiverHeadline market={market} total={total} sectors={sectors} />
        </div>
        <MarketPicker market={market} onSelect={setMarket} groupRef={marketsRef} enabled={enabled} />
      </div>
      {!on ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="업종별 수급" skeleton={RIVER_SKELETON}>
          {(card) => {
            const failed = card.sectors.status !== "ok" ? card.sectors : card.flows.status !== "ok" ? card.flows : null;
            if (failed !== null) return <CardError message={failed.error.message} code={failed.error.code} retry={() => void query.refetch()} />;
            if (sectors.every((sector) => turnoverOf(sector.net) === 0)) return <EmptyNote>아직 집계된 업종별 수급이 없습니다</EmptyNote>;
            return (
              <div className="rv-body" key={market}>
                <RiverPlot label={MARKET_LABEL[market]} sectors={sectors} total={total} leadRef={leadRef} />
                <div className="rv-foot">
                  <button type="button" className="btn btn-sm" aria-expanded={tableShown} onClick={() => setTableShown((shown) => !shown)}>
                    {tableShown ? "표 접기" : "표로 보기"}
                  </button>
                  <FeedMark received={card.context.source} />
                </div>
              </div>
            );
          }}
        </Loaded>
      )}
      {tableShown && <SectorRankTable onPick={onPickSector} enabled={enabled} />}
    </MarketSection>
  );
}
