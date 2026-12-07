import { useMemo, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { useMarketSectors, useMarketThemes } from "../../api/marketOverview";
import { legendStops, needsStrongInk, rateFill, rateSide, type ColorRange } from "../../lib/heat/colors";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useElementSize } from "../heatmap-page/useElementSize";
import { feedBrokerOf, useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { CardShell, EmptyNote, FeedUnavailable, Loaded, MarketBasisBadge, PartView } from "./CardPart";
import { SectorPanel, type SectorPanelMode } from "./SectorPanel";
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
  sectors,
  selected,
  onHover,
  onSelect,
}: {
  sectors: readonly MarketOverviewSector[];
  selected: string | null;
  onHover: (code: string | null) => void;
  onSelect: (code: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const mapW = size.w > 0 ? size.w : MAP_WIDTH;
  const mapH = size.h > 0 ? size.h : MAP_HEIGHT;
  const mapSectors = useMemo(() => sectors.filter((sector) => (sector.partOf ?? null) === null), [sectors]);
  const tiles = useMemo(() => layoutSectorMap(mapSectors, mapW, mapH), [mapSectors, mapW, mapH]);
  if (tiles.length === 0) return <EmptyNote>표시할 업종이 없습니다</EmptyNote>;
  const byCode = new Map(mapSectors.map((sector) => [sector.code, sector]));
  return (
    <div className="mk-map" role="group" aria-label="업종 지도" ref={box}>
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
            aria-pressed={selected === sector.code}
            aria-label={`${sector.name} ${signedRate(sector.changeRate)} 거래대금 ${formatEok(sector.tradeValueEok)}`}
            style={{ left: `${(tile.x / mapW) * 100}%`, top: `${(tile.y / mapH) * 100}%`, width: `${(tile.w / mapW) * 100}%`, height: `${(tile.h / mapH) * 100}%`, background: rateFill(sector.changeRate, RANGE) }}
            onMouseEnter={() => onHover(sector.code)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(sector.code)}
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

export function SectorCard({
  scope,
  market,
  selectedSector,
  onSelectSector,
  onJumpRrg,
  enabled,
}: {
  scope: MarketOverviewScope;
  market: Market;
  selectedSector: string | null;
  onSelectSector: (code: string | null) => void;
  onJumpRrg: (code: string) => void;
  enabled: boolean;
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const on = useOverviewOn("sectors");
  const streaksOn = useOverviewOn("streaks");
  const marketSource = useMarketSource();
  const themesOn = streaksOn && feedBrokerOf(marketSource) !== "kis";
  const [panelMode, setPanelMode] = useState<SectorPanelMode>("sectors");
  const query = useMarketSectors(market, { enabled: enabled && on });
  const themesQuery = useMarketThemes({ enabled: enabled && panelMode === "themes" && themesOn });
  const [hovered, setHovered] = useState<string | null>(null);

  const sectorsList = query.data?.sectors.status === "ok" ? query.data.sectors.value : null;
  const themeCount = themesQuery.data?.themes.status === "ok" ? themesQuery.data.themes.value.length : null;
  const selected = sectorsList?.find((sector) => sector.code === selectedSector) ?? null;
  const hoveredSector = sectorsList?.find((sector) => sector.code === hovered) ?? null;

  const handleTileSelect = (code: string) => {
    setPanelMode("sectors");
    onSelectSector(selected?.code === code ? null : code);
  };

  const hint =
    hoveredSector !== null ? (
      <span className="mk-sector-hover">
        <strong>{hoveredSector.name}</strong>{" "}
        <span className="mk-num" data-tone={toneOf(hoveredSector.changeRate)}>{signedRate(hoveredSector.changeRate)}</span>{" "}
        <span className="mk-num">· 거래대금 {formatEok(hoveredSector.tradeValueEok)}</span>
      </span>
    ) : desktop ? (
      "업종 칸에 올리면 요약이 보이고, 누르면 옆 패널에 주체별 수급이 고정됩니다"
    ) : (
      "업종 칸을 누르면 아래 패널에 주체별 수급이 열립니다"
    );

  return (
    <CardShell
      title="업종 지도"
      card="sector"
      basis={
        <>
          <MarketBasisBadge scope={scope} />
          {query.data?.context.phase === "preMarket" && <Badge>전일 종가 · 09:00 개시</Badge>}
        </>
      }
      controls={
        <>
          <span className="mk-card-meta">칸 크기 거래대금 · 색 등락률</span>
          <SectorLegend />
        </>
      }
      hint={hint}
      source={panelMode === "themes" ? (themesOn ? themesQuery.data?.source : query.data?.context.source) : query.data?.context.source}
    >
      <div className="mk-sector-layout">
        <div className="mk-sector-main">
          {!on ? (
            <FeedUnavailable />
          ) : (
            <Loaded query={query} label="업종 지도" skeleton={SECTOR_SKELETON}>
              {(card) => (
                <PartView part={card.sectors} onRetry={() => void query.refetch()}>
                  {(sectors) => (
                    <SectorMap
                      sectors={sectors}
                      selected={selected?.code ?? null}
                      onHover={setHovered}
                      onSelect={handleTileSelect}
                    />
                  )}
                </PartView>
              )}
            </Loaded>
          )}
        </div>
        <SectorPanel
          scope={scope}
          mode={panelMode}
          onModeChange={setPanelMode}
          sectorsOn={on}
          themesOn={themesOn}
          themeCount={themeCount}
          sectors={sectorsList}
          flowsPart={query.data?.flows ?? null}
          phase={query.data?.context.phase}
          selected={selected}
          onSelectSector={onSelectSector}
          onJumpRrg={onJumpRrg}
          onRetry={() => void query.refetch()}
          enabled={enabled}
        />
      </div>
    </CardShell>
  );
}
