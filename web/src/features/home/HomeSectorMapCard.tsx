import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { needsStrongInk, rateFill } from "../../lib/heat/colors";
import { useMarketSectors } from "../../session/marketOverview";
import { useFeedLink } from "../../stores/kiwoomLink";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatEok, signedRate, toneOf } from "../market-page/marketFormat";
import {
  layoutSectorMap,
  SECTOR_RATE_RANGE,
  sectorTileLabel,
  sectorTileTier,
} from "../market-page/sectorMap";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useOverviewOn } from "../status/marketFeed";

const FALLBACK_WIDTH = 520;
const FALLBACK_HEIGHT = 264;

function HomeSectorGrid({
  sectors,
  onHover,
  onSelect,
}: {
  readonly sectors: readonly MarketOverviewSector[];
  readonly onHover: (sector: MarketOverviewSector | null) => void;
  readonly onSelect: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const mapW = size.w > 0 ? size.w : FALLBACK_WIDTH;
  const mapH = size.h > 0 ? size.h : FALLBACK_HEIGHT;
  const tiles = useMemo(() => layoutSectorMap(sectors, mapW, mapH), [sectors, mapW, mapH]);
  const byCode = useMemo(() => new Map(sectors.map((sector) => [sector.code, sector])), [sectors]);

  if (tiles.length === 0) {
    return <EmptyState kind="none" title="표시할 업종이 없습니다" />;
  }

  return (
    <div className="home-sector-map" role="group" aria-label="코스피 업종 지도" ref={box}>
      {tiles.map((tile) => {
        const sector = byCode.get(tile.code);
        if (!sector) return null;
        const label = sectorTileLabel(tile.w, tile.h);
        const tier = sectorTileTier(tile.w, tile.h);
        return (
          <button
            key={tile.code}
            type="button"
            className="home-sector-tile"
            data-sector-code={sector.code}
            data-tier={tier}
            data-strong={needsStrongInk(sector.changeRate, SECTOR_RATE_RANGE)}
            aria-label={`${sector.name} ${signedRate(sector.changeRate)} 거래대금 ${formatEok(sector.tradeValueEok)}`}
            style={{
              left: `${(tile.x / mapW) * 100}%`,
              top: `${(tile.y / mapH) * 100}%`,
              width: `${(tile.w / mapW) * 100}%`,
              height: `${(tile.h / mapH) * 100}%`,
              background: rateFill(sector.changeRate, SECTOR_RATE_RANGE),
            }}
            onMouseEnter={() => onHover(sector)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(sector)}
            onBlur={() => onHover(null)}
            onClick={onSelect}
          >
            {label === "full" && <span className="home-sector-name">{sector.name}</span>}
            {label !== "none" && (
              <span className="home-sector-rate num">{signedRate(sector.changeRate)}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function HomeSectorMapCard() {
  const navigate = useNavigate();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const sectorsOn = useOverviewOn("sectors");
  const query = useMarketSectors("kospi", { enabled: connected && sectorsOn });
  const [hovered, setHovered] = useState<MarketOverviewSector | null>(null);

  const sectorsPart = query.data?.sectors;
  const sectors = sectorsPart?.status === "ok" ? sectorsPart.value : [];
  const receivedAt = sectors.length > 0 ? (query.data?.context.receivedAt ?? null) : null;

  const renderBody = () => {
    if (!connected) {
      return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    }
    if (!sectorsOn) {
      return <EmptyState kind="none" title="지금 연결에서는 업종 지도를 볼 수 없습니다" />;
    }
    if (query.isPending) {
      return <Skeleton label="업종 지도를 불러오는 중" shape="chart" minHeight={FALLBACK_HEIGHT} />;
    }
    if (query.isError || sectorsPart?.status === "failed") {
      return (
        <ErrorState
          message="업종 지도를 받지 못했습니다"
          retry={() => void query.refetch()}
        />
      );
    }
    if (sectors.length === 0) {
      return <EmptyState kind="none" title="표시할 업종이 없습니다" />;
    }

    return (
      <>
        <HomeSectorGrid
          sectors={sectors}
          onHover={setHovered}
          onSelect={() => navigate("/heatmap")}
        />
        <div className="home-sector-foot">
          {hovered !== null ? (
            <span className="home-sector-hover">
              <strong>{hovered.name}</strong>{" "}
              <span className="num" data-tone={toneOf(hovered.changeRate)}>
                {signedRate(hovered.changeRate)}
              </span>{" "}
              <span className="num">· 거래대금 {formatEok(hovered.tradeValueEok)}</span>
            </span>
          ) : (
            <span className="home-sector-hint">업종 타일을 누르면 히트맵으로 이동합니다</span>
          )}
        </div>
      </>
    );
  };

  return (
    <section className="home-card" data-home-section="sectors" aria-label="업종 지도">
      <div className="home-card-bar">
        <div className="home-card-title-group">
          <h2 className="home-card-title">업종 지도</h2>
          {receivedAt !== null && <DataAgeNote recordedAt={receivedAt} cadence="marketOverview" />}
        </div>
        <Link to="/heatmap" className="home-more-link">
          더 보기 →
        </Link>
      </div>
      <div className="home-card-content">{renderBody()}</div>
    </section>
  );
}
