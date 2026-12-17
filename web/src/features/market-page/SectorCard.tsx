import { useMemo, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { useMarketSectors, useMarketThemes } from "../../session/marketOverview";
import { legendStops, needsStrongInk, rateFill, rateSide, type ColorRange } from "../../lib/heat/colors";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useElementSize } from "../heatmap-page/useElementSize";
import { feedBrokerOf, useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { CardShell, EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { SectorPanel } from "./SectorPanel";
import { ThemePanel } from "./ThemePanel";
import { MARKET_LABEL } from "./derivedFormat";
import { formatEok, signedRate, toneOf } from "./marketFormat";
import { marketsOf } from "./marketUrlState";
import { layoutSectorMap, SECTOR_RATE_RANGE, sectorTileLabel, sectorTileTier } from "./sectorMap";

const MAP_WIDTH = 100;
const MAP_HEIGHT = 44;
const RANGE = SECTOR_RATE_RANGE satisfies ColorRange;
type SectorView = "sectors" | "themes";

const SECTOR_VIEWS: readonly SegmentedOption<SectorView>[] = [
  { value: "sectors", label: "업종 수급" },
  { value: "themes", label: "장중 테마" },
];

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
  selected,
  onHover,
  onSelect,
}: {
  market: Market;
  sectors: readonly MarketOverviewSector[];
  selected: string | null;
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
            aria-pressed={selected === sector.code}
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

function MarketSectors({
  scope,
  market,
  selectedSector,
  onSelectSector,
  onHover,
  onJumpRrg,
  panelShown,
  enabled,
}: {
  scope: MarketOverviewScope;
  market: Market;
  selectedSector: string | null;
  onSelectSector: (code: string | null) => void;
  onHover: (sector: MarketOverviewSector | null) => void;
  onJumpRrg: (code: string) => void;
  panelShown: boolean;
  enabled: boolean;
}) {
  const query = useMarketSectors(market, { enabled });
  const sectors = query.data?.sectors.status === "ok" ? query.data.sectors.value : null;
  const selected = sectors?.find((sector) => sector.code === selectedSector) ?? null;
  const onRetry = () => void query.refetch();
  return (
    <>
      <MarketHead market={market}>{query.data?.context.phase === "preMarket" && <Badge>전일 종가 · 09:00 개시</Badge>}</MarketHead>
      <div className="mk-sector-layout">
        <div className="mk-sector-main">
          <Loaded query={query} label="업종 지도" skeleton={SECTOR_SKELETON}>
            {(card) => (
              <PartView part={card.sectors} onRetry={onRetry}>
                {(shown) => (
                  <SectorMap
                    market={market}
                    sectors={shown}
                    selected={selected?.code ?? null}
                    onHover={onHover}
                    onSelect={(code) => onSelectSector(selected?.code === code ? null : code)}
                  />
                )}
              </PartView>
            )}
          </Loaded>
        </div>
        {panelShown && (
          <SectorPanel
            scope={scope}
            market={market}
            sectors={sectors}
            flowsPart={query.data?.flows ?? null}
            phase={query.data?.context.phase}
            selected={selected}
            onSelectSector={onSelectSector}
            onJumpRrg={onJumpRrg}
            onRetry={onRetry}
            enabled={enabled}
          />
        )}
      </div>
    </>
  );
}

export function SectorCard({
  scope,
  selectedSector,
  onSelectSector,
  onJumpRrg,
  enabled,
}: {
  scope: MarketOverviewScope;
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
  const [view, setView] = useState<SectorView>("sectors");
  const [hovered, setHovered] = useState<MarketOverviewSector | null>(null);
  const sectorsSource = useMarketSectors(marketsOf(scope)[0], { enabled: enabled && on }).data?.context.source;
  const themesSource = useMarketThemes({ enabled: enabled && view === "themes" && themesOn }).data?.source;

  const selectSector = (code: string | null) => {
    setView("sectors");
    onSelectSector(code);
  };

  const hint =
    hovered !== null ? (
      <span className="mk-sector-hover">
        <strong>{hovered.name}</strong>{" "}
        <span className="mk-num" data-tone={toneOf(hovered.changeRate)}>{signedRate(hovered.changeRate)}</span>{" "}
        <span className="mk-num">· 거래대금 {formatEok(hovered.tradeValueEok)}</span>
      </span>
    ) : desktop ? (
      "업종 칸에 올리면 요약이 보이고, 누르면 패널에 주체별 수급이 고정됩니다"
    ) : (
      "업종 칸을 누르면 아래 패널에 주체별 수급이 열립니다"
    );

  return (
    <CardShell
      title="업종 지도"
      card="sector"
      controls={
        <>
          <SectorLegend />
          <Segmented label="업종 보기" mode="pressed" size="sm" value={view} options={SECTOR_VIEWS} onChange={(next) => setView(next)} />
        </>
      }
      hint={hint}
      source={view === "themes" && themesOn ? themesSource : sectorsSource}
    >
      <div className="mk-sector-body" data-scope={scope} data-view={view}>
        {!on ? (
          <FeedUnavailable />
        ) : (
          <MarketColumns scope={scope}>
            {(market) => (
              <MarketSectors
                scope={scope}
                market={market}
                selectedSector={selectedSector}
                onSelectSector={selectSector}
                onHover={setHovered}
                onJumpRrg={onJumpRrg}
                panelShown={view === "sectors"}
                enabled={enabled}
              />
            )}
          </MarketColumns>
        )}
        {view === "themes" && <ThemePanel on={themesOn} enabled={enabled} />}
      </div>
    </CardShell>
  );
}
