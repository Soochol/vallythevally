import { type Ref, useMemo, useState } from "react";
import type { Market } from "../../../api/generated/Market";
import type { MarketFearGreedDay } from "../../../api/generated/MarketFearGreedDay";
import type { MarketOverviewSectorsCard } from "../../../api/generated/MarketOverviewSectorsCard";
import { useMarketFearGreed, useMarketIndex, useMarketSectors } from "../../../session/marketOverview";
import { Freshness, type FreshnessSource } from "../../pages/Freshness";
import { useOverviewOn } from "../../status/marketFeed";
import { CardError, EmptyNote, FeedMark, FeedUnavailable, Loaded } from "../CardPart";
import { MARKET_LABEL } from "../derivedFormat";
import { MarketSection } from "../MarketSection";
import { sectionOf } from "../marketSections";
import { SectorRankTable } from "../SectorRankTable";
import { FearGreed } from "./FearGreed";
import { FearGreedDetail } from "./FearGreedDetail";
import { MarketPicker } from "./MarketPicker";
import { RiverPlot } from "./RiverPlot";
import { riverSectorsOf, turnoverOf, withOther, type InvestorAmounts, type RiverSector } from "./riverModel";
import type { LeadRef } from "./useRiverArrival";
import "./river.css";

const SECTION = sectionOf("river");
const RIVER_SKELETON = { shape: "chart", minHeight: "var(--rv-height)" } as const;
const NO_SECTORS: readonly RiverSector[] = [];
const NO_DAYS: readonly MarketFearGreedDay[] = [];

const sumOf = (sectors: readonly RiverSector[]): InvestorAmounts =>
  withOther(
    sectors.reduce((sum, sector) => sum + sector.net.foreign, 0),
    sectors.reduce((sum, sector) => sum + sector.net.institution, 0),
    sectors.reduce((sum, sector) => sum + sector.net.individual, 0),
  );

const sectorsOfCard = (card: MarketOverviewSectorsCard | undefined): readonly RiverSector[] =>
  card?.sectors.status === "ok" && card.flows.status === "ok" ? riverSectorsOf(card.sectors.value, card.flows.value) : NO_SECTORS;

export function RiverSection({ marketsRef, freshness, leadRef, enabled }: { marketsRef: Ref<HTMLElement>; freshness: FreshnessSource; leadRef?: LeadRef; enabled: boolean }) {
  const [market, setMarket] = useState<Market>("kospi");
  const [tableShown, setTableShown] = useState(false);
  const on = useOverviewOn("sectors");
  const indexOn = useOverviewOn("index");
  const moodDays = useMarketFearGreed({ enabled: enabled && indexOn }).data?.days ?? NO_DAYS;
  const latestMood = moodDays.at(-1);
  const [moodOpen, setMoodOpen] = useState(false);
  const [pickedMood, setPickedMood] = useState<MarketFearGreedDay | null>(null);
  const moodShown = moodOpen && latestMood !== undefined;
  const query = useMarketSectors(market, { enabled: enabled && on });
  const investors = useMarketIndex(market, { enabled: enabled && indexOn }).data?.investors;
  const sectors = useMemo(() => sectorsOfCard(query.data?.context.market === market ? query.data : undefined), [query.data, market]);
  const total = useMemo<InvestorAmounts>(() => {
    if (investors?.status !== "ok" || investors.value === null) return sumOf(sectors);
    return withOther(Number(investors.value.foreignEok), Number(investors.value.institutionEok), Number(investors.value.individualEok));
  }, [investors, sectors]);

  const showMood = (open: boolean) => {
    setMoodOpen(open);
    setPickedMood(null);
  };
  const showRiver = (next: Market) => {
    setMarket(next);
    showMood(false);
  };

  return (
    <MarketSection section={SECTION}>
      <div className="rv-hero">
        <h2 className="sr-only">{moodShown ? "공포와 탐욕" : `${MARKET_LABEL[market]} 투자자별 돈의 흐름`}</h2>
        <MarketPicker market={market} onSelect={showRiver} groupRef={marketsRef} enabled={enabled} lit={!moodShown} />
        {latestMood !== undefined && <FearGreed days={moodDays} latest={latestMood} picked={pickedMood} open={moodShown} onToggle={() => showMood(!moodShown)} />}
        <Freshness source={freshness} />
      </div>
      <div className="rv-stage" data-mood={moodShown ? "" : undefined}>
        <div className="rv-river">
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
                    <RiverPlot label={MARKET_LABEL[market]} sectors={sectors} total={total} leadRef={leadRef} paused={moodShown} />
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
        </div>
        {moodShown && <FearGreedDetail days={moodDays} latest={latestMood} picked={pickedMood} onPick={setPickedMood} />}
      </div>
      {tableShown && !moodShown && <SectorRankTable enabled={enabled} />}
    </MarketSection>
  );
}
