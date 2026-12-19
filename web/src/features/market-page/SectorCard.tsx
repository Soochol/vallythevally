import { useMemo, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { useMarketSectors } from "../../session/marketOverview";
import { legendStops, needsStrongInk, rateFill, rateSide, type ColorRange } from "../../lib/heat/colors";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useElementSize } from "../heatmap-page/useElementSize";
import { useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { CardShell, EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { MARKET_LABEL } from "./derivedFormat";
import { formatEok, signedRate, toneOf } from "./marketFormat";
import { layoutSectorMap, SECTOR_RATE_RANGE, sectorTileLabel, sectorTileTier } from "./sectorMap";

const MAP_WIDTH = 100;
const MAP_HEIGHT = 44;
const RANGE = SECTOR_RATE_RANGE satisfies ColorRange;
const SECTOR_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-map)" } as const;

function SectorLegend() {
  return (
    <span className="mk-sector-legend" role="img" aria-label={`색 범례 하락 ${signedRate(-RANGE)}에서 상승 ${signedRate(RANGE)}`}>
      <span aria-hidden="true">{signedRate(-RANGE)}</span>
      {legendStops(RANGE).map((stop) => <i key={stop.rate} style={{ background: stop.fill }} aria-hidden="true" />)}
      <span aria-hidden="true">{signedRate(RANGE)}</span>
    </span>
  );
}

function SectorMap({
  market,
  sectors,
  onHover,
  onSelect,
}: {
  market: Market;
  sectors: readonly MarketOverviewSector[];
  onHover: (sector: MarketOverviewSector | null) => void;
  onSelect: (code: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const mapW = size.w > 0 ? size.w : MAP_WIDTH;
  const mapH = size.h > 0 ? size.h : MAP_HEIGHT;
  const tiles = useMemo(() => layoutSectorMap(sectors, mapW, mapH), [sectors, mapW, mapH]);
  if (tiles.length === 0) return <EmptyNote>표시할 업종이 없습니다</EmptyNote>;
  const byCode = new Map(sectors.map((sector) => [sector.code, sector]));
  return (
    <div className="mk-map" role="group" aria-label={`${MARKET_LABEL[market]} 업종 지도`} ref={box}>
      {tiles.map((tile) => {
        const sector = byCode.get(tile.code)!;
        const widthPx = (tile.w / mapW) * size.w;
        const heightPx = (tile.h / mapH) * size.h;
        const label = sectorTileLabel(widthPx, heightPx);
        const tier = sectorTileTier(widthPx, heightPx);
        const showValue = tier === "xl" || tier === "lg";
        return (
          <button
            key={tile.code}
            type="button"
            className="mk-tile"
            data-code={sector.code}
            data-side={rateSide(sector.changeRate)}
            data-label={label}
            data-tier={tier}
            data-strong={needsStrongInk(sector.changeRate, RANGE)}
            aria-label={`${sector.name} ${signedRate(sector.changeRate)} 거래대금 ${formatEok(sector.tradeValueEok)}`}
            style={{ left: `${(tile.x / mapW) * 100}%`, top: `${(tile.y / mapH) * 100}%`, width: `${(tile.w / mapW) * 100}%`, height: `${(tile.h / mapH) * 100}%`, background: rateFill(sector.changeRate, RANGE) }}
            onMouseEnter={() => onHover(sector)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(sector)}
            onBlur={() => onHover(null)}
            onClick={() => onSelect(sector.code)}
          >
            {label === "full" && <span className="mk-tile-name">{sector.name}</span>}
            {label !== "none" && <span className="mk-tile-rate mk-num">{signedRate(sector.changeRate)}</span>}
            {showValue && <span className="mk-tile-val mk-num">{formatEok(sector.tradeValueEok)}</span>}
          </button>
        );
      })}
    </div>
  );
}

function MarketSectors({ market, onHover, onPick, enabled }: { market: Market; onHover: (sector: MarketOverviewSector | null) => void; onPick: (code: string) => void; enabled: boolean }) {
  const query = useMarketSectors(market, { enabled });
  return (
    <>
      <MarketHead market={market}>{query.data?.context.phase === "preMarket" && <Badge>전일 종가 · 09:00 개시</Badge>}</MarketHead>
      <Loaded query={query} label="업종 지도" skeleton={SECTOR_SKELETON}>
        {(card) => (
          <PartView part={card.sectors} onRetry={() => void query.refetch()}>
            {(shown) => <SectorMap market={market} sectors={shown} onHover={onHover} onSelect={onPick} />}
          </PartView>
        )}
      </Loaded>
    </>
  );
}

export function SectorCard({ onPick, enabled }: { onPick: (code: string) => void; enabled: boolean }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const on = useOverviewOn("sectors");
  const [hovered, setHovered] = useState<MarketOverviewSector | null>(null);
  const source = useMarketSectors("kospi", { enabled: enabled && on }).data?.context.source;

  const hint =
    hovered !== null ? (
      <span className="mk-sector-hover">
        <strong>{hovered.name}</strong>{" "}
        <span className="mk-num" data-tone={toneOf(hovered.changeRate)}>{signedRate(hovered.changeRate)}</span>{" "}
        <span className="mk-num">· 거래대금 {formatEok(hovered.tradeValueEok)}</span>
      </span>
    ) : desktop ? (
      "\u00a0"
    ) : undefined;

  return (
    <CardShell title="업종 지도" card="sector" controls={<SectorLegend />} hint={hint} source={source}>
      {!on ? <FeedUnavailable /> : <MarketColumns>{(market) => <MarketSectors market={market} onHover={setHovered} onPick={onPick} enabled={enabled} />}</MarketColumns>}
    </CardShell>
  );
}
