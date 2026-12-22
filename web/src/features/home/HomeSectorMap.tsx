import { useMemo, useRef } from "react";
import { useNavigate } from "react-router";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import { useMarketSectors } from "../../session/marketOverview";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatEok, signedRate } from "../market-page/marketFormat";
import { layoutSectorMap } from "../market-page/sectorMap";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useOverviewOn } from "../status/marketFeed";
import { buildSectorTitle, sectorTileFill, sectorTileText } from "./homeModel";
import { HomeSectionHead } from "./HomeSectionHead";

const PLACEHOLDER_HEIGHT = 360;

function SectorMap({ sectors, onSelect }: { readonly sectors: readonly MarketOverviewSector[]; readonly onSelect: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const tiles = useMemo(() => layoutSectorMap(sectors, size.w, size.h), [sectors, size.w, size.h]);
  const byCode = useMemo(() => new Map(sectors.map((sector) => [sector.code, sector])), [sectors]);

  return (
    <div className="home-sector-map" role="group" aria-label="코스피 업종 지도" ref={box}>
      {tiles.map((tile) => {
        const sector = byCode.get(tile.code);
        if (sector === undefined) return null;
        const text = sectorTileText(tile.w, tile.h, sector.name);
        const summary = `${sector.name} ${signedRate(sector.changeRate)} 거래대금 ${formatEok(sector.tradeValueEok)}`;
        return (
          <button
            key={tile.code}
            type="button"
            className="home-sector-tile"
            data-sector-code={sector.code}
            data-edge={tile.x < 1 ? "start" : undefined}
            aria-label={summary}
            title={summary}
            style={{
              left: tile.x,
              top: tile.y,
              width: tile.w,
              height: tile.h,
              ["--home-tile-pad" as string]: `${text.padPx}px`,
              ["--home-tile-font" as string]: `${text.fontPx}px`,
              background: sectorTileFill(sector.changeRate),
            }}
            onClick={onSelect}
          >
            {text.lines > 0 && <span className="home-sector-name">{sector.name}</span>}
            {text.lines > 1 && (
              <span className="home-sector-figures num">
                {signedRate(sector.changeRate)}
                {text.lines > 2 && <small>거래대금 {formatEok(sector.tradeValueEok)}</small>}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function HomeSectorMap({ connected, marketTradeValueEok }: { readonly connected: boolean; readonly marketTradeValueEok: number | null }) {
  const navigate = useNavigate();
  const sectorsOn = useOverviewOn("sectors");
  const query = useMarketSectors("kospi", { enabled: connected && sectorsOn });
  const part = query.data?.sectors;
  const sectors = part?.status === "ok" ? part.value : [];
  const title = buildSectorTitle(sectors, marketTradeValueEok);

  const notice = (() => {
    if (!connected) return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    if (!sectorsOn) return <EmptyState kind="none" title="지금 연결에서는 업종 지도를 볼 수 없습니다" />;
    if (title !== null) return null;
    if (query.isPending) return <Skeleton label="업종 지도를 불러오는 중" shape="chart" minHeight={PLACEHOLDER_HEIGHT} />;
    if (query.isError || part?.status === "failed") {
      return <ErrorState message="업종 지도를 받지 못했습니다" retry={() => void query.refetch()} />;
    }
    return <EmptyState kind="none" title="표시할 업종이 없습니다" />;
  })();

  return (
    <section className="home-section" data-home-section="sectors" data-bleed="" aria-label="업종 지도">
      <HomeSectionHead
        title={title ?? "코스피 업종"}
        sub="면적은 거래대금, 색은 등락률입니다."
        more={{ to: "/heatmap", label: "히트맵" }}
      />
      {notice === null ? (
        <SectorMap sectors={sectors} onSelect={() => navigate("/heatmap")} />
      ) : (
        <div className="home-sector-notice">{notice}</div>
      )}
    </section>
  );
}
