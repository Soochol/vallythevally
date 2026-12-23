import { useMemo, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewRrg } from "../../api/generated/MarketOverviewRrg";
import { useMarketPro, useMarketSectors } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { Segmented } from "../ui/Segmented";
import { EmptyNote, FeedMark, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MARKET_LABEL } from "./derivedFormat";
import { formatCount } from "./marketFormat";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { MARKETS, type RrgMode } from "./marketUrlState";
import { RRG_QUADRANT_LABEL } from "./proFormat";
import { subject } from "../../lib/josa";
import { joined } from "./river/riverStory";
import { riverSectorsOf } from "./river/riverModel";
import { RotationMap, type RotationFilter } from "./RotationMap";
import { SectorFlowMap, type TileMeasure } from "./SectorFlowMap";
import "./rotation.css";

const SECTION = sectionOf("sectors");
const ROTATION_SKELETON = { shape: "chart", minHeight: "var(--rt-map-h)" } as const;
const TILES_SKELETON = { shape: "chart", minHeight: "var(--rt-tiles-h)" } as const;

const MODE_OPTIONS = [
  { value: "themes", label: "테마" },
  { value: "sectors", label: "업종" },
] as const satisfies readonly { value: RrgMode; label: string }[];

const FILTERS = ["all", "leading", "improving", "weakening", "lagging"] as const satisfies readonly RotationFilter[];

const MEASURE_OPTIONS = [
  { value: "rate", label: "등락률" },
  { value: "foreign", label: "외국인" },
  { value: "institution", label: "기관" },
  { value: "individual", label: "개인" },
] as const satisfies readonly { value: TileMeasure; label: string }[];

function leadersHeadline(rrg: MarketOverviewRrg | null, mode: RrgMode): string | null {
  if (rrg === null) return null;
  const leading = rrg[mode]
    .filter((series) => series.quadrant === "leading")
    .map((series) => ({ name: series.name, last: series.points.at(-1) }))
    .flatMap(({ name, last }) => (last === undefined ? [] : [{ name, reach: Math.hypot(last.rsRatio - 100, last.rsMomentum - 100) }]))
    .toSorted((a, b) => b.reach - a.reach);
  const [first, second] = leading;
  if (first === undefined) return null;
  const names = second === undefined ? first.name : `${joined(first.name)} ${second.name}`;
  return `${subject(names)} ${mode === "themes" ? "테마를" : "업종을"} 이끌고 있습니다`;
}

function MarketTiles({ market, measure, onPick, enabled }: { market: Market; measure: TileMeasure; onPick: (code: string) => void; enabled: boolean }) {
  const query = useMarketSectors(market, { enabled });
  return (
    <div className="rt-market">
      <div className="rt-market-name">
        <h4>{MARKET_LABEL[market]}</h4>
        {query.data?.context.phase === "preMarket" && <Badge>전일 종가 · 09:00 개시</Badge>}
        <FeedMark received={query.data?.context.source} />
      </div>
      <Loaded query={query} label="업종 지도" skeleton={TILES_SKELETON}>
        {(card) => (
          <PartView part={card.sectors} onRetry={() => void query.refetch()}>
            {(sectors) => (
              <PartView part={card.flows} onRetry={() => void query.refetch()}>
                {(flows) => <SectorFlowMap market={market} sectors={riverSectorsOf(sectors, flows)} measure={measure} onPick={onPick} />}
              </PartView>
            )}
          </PartView>
        )}
      </Loaded>
    </div>
  );
}

export interface RotationPin {
  readonly pinned: string | null;
  readonly onPin: (code: string | null) => void;
}

export function SectorsSection({ rotationShown, rrgMode, onRrgModeChange, pin, onPickSector, enabled }: { rotationShown: boolean; rrgMode: RrgMode; onRrgModeChange: (next: RrgMode) => void; pin: RotationPin; onPickSector: (code: string) => void; enabled: boolean }) {
  const [filter, setFilter] = useState<RotationFilter>("all");
  const [measure, setMeasure] = useState<TileMeasure>("rate");
  const sectorsOn = useOverviewOn("sectors");
  const query = useMarketPro("all", { enabled: enabled && rotationShown });
  const rrg = query.data?.rrg.status === "ok" ? query.data.rrg.value : null;
  const counts = useMemo(() => {
    const list = rrg?.[rrgMode] ?? [];
    return new Map(FILTERS.map((id) => [id, id === "all" ? list.length : list.filter((series) => series.quadrant === id).length]));
  }, [rrg, rrgMode]);
  const changeMode = (next: RrgMode) => {
    pin.onPin(null);
    setFilter("all");
    onRrgModeChange(next);
  };
  return (
    <MarketSection section={SECTION} headline={leadersHeadline(rrg, rrgMode)} lead={rotationShown ? "점은 지금 자리, 꼬리는 지나온 길입니다. 오른쪽일수록 시장보다 강하고 위일수록 힘이 붙고 있습니다." : undefined}>
      <div className="rt-body" data-solo={rotationShown ? undefined : ""}>
        {rotationShown && (
          <div className="rt-rotation">
            <div className="rt-controls">
              <Segmented<RotationFilter>
                label="자리 고르기"
                mode="pressed"
                size="sm"
                value={filter}
                options={FILTERS.map((id) => ({ value: id, label: `${id === "all" ? "전체" : RRG_QUADRANT_LABEL[id]} ${formatCount(counts.get(id) ?? 0)}`, disabled: id !== "all" && counts.get(id) === 0 }))}
                onChange={setFilter}
              />
              <Segmented label="테마·업종" mode="pressed" size="sm" value={rrgMode} options={MODE_OPTIONS} onChange={changeMode} />
            </div>
            <Loaded query={query} label="순환 지도" skeleton={ROTATION_SKELETON}>
              {(card) => (
                <PartView part={card.rrg} onRetry={() => void query.refetch()}>
                  {(value) => value[rrgMode].length === 0 ? <EmptyNote>순환 지도에 그릴 자료가 없습니다</EmptyNote> : <RotationMap list={value[rrgMode]} filter={filter} pinned={pin.pinned} onPin={pin.onPin} />}
                </PartView>
              )}
            </Loaded>
          </div>
        )}
        <div className="rt-sectors">
          <div className="rt-controls">
            <h3 className="page-part-title">업종 지도</h3>
            <Segmented<TileMeasure> label="색 기준" mode="pressed" size="sm" value={measure} options={MEASURE_OPTIONS} onChange={setMeasure} />
          </div>
          <p className="rt-note">{measure === "rate" ? "넓이는 거래대금, 색은 등락률입니다." : "넓이는 거래대금, 색은 거래대금에 견준 순매수입니다."}</p>
          {!sectorsOn ? <FeedUnavailable /> : MARKETS.map((market) => <MarketTiles key={market} market={market} measure={measure} onPick={onPickSector} enabled={enabled} />)}
        </div>
      </div>
    </MarketSection>
  );
}
