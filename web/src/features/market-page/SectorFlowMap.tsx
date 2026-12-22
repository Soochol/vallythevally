import { useMemo, useRef } from "react";
import type { Market } from "../../api/generated/Market";
import { needsStrongInk, rateFill, type ColorRange } from "../../lib/heat/colors";
import { useElementSize } from "../heatmap-page/useElementSize";
import { MARKET_LABEL } from "./derivedFormat";
import { formatEok, signedEok, signedRate } from "./marketFormat";
import type { RiverSector } from "./river/riverModel";
import { layoutSectorMap, SECTOR_RATE_RANGE, sectorTileLabel, sectorTileTier } from "./sectorMap";

export type TileMeasure = "rate" | "foreign" | "institution" | "individual";

const NET_SHARE_RANGE: ColorRange = 15;
const AMOUNT_MIN_WIDTH_PX = 58;
const NAMED_MIN_HEIGHT_PX = 44;

export function tileColorOf(sector: RiverSector, measure: TileMeasure): { value: number; range: ColorRange } {
  if (measure === "rate") return { value: sector.changeRate, range: SECTOR_RATE_RANGE };
  return { value: sector.tradeValueEok === 0 ? 0 : (sector.net[measure] / sector.tradeValueEok) * 100, range: NET_SHARE_RANGE };
}

export function SectorFlowMap({ market, sectors, measure, onPick }: { market: Market; sectors: readonly RiverSector[]; measure: TileMeasure; onPick: (code: string) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const { w, h } = useElementSize(boxRef);
  const tiles = useMemo(() => layoutSectorMap(sectors, w, h), [sectors, w, h]);
  const byCode = useMemo(() => new Map(sectors.map((sector) => [sector.code, sector])), [sectors]);
  return (
    <div className="mk-map rt-tiles" ref={boxRef} role="group" aria-label={`${MARKET_LABEL[market]} 업종 지도`}>
      {tiles.map((tile) => {
        const sector = byCode.get(tile.code)!;
        const { value, range } = tileColorOf(sector, measure);
        const roomy = sectorTileLabel(tile.w, tile.h);
        const named = roomy === "full" && tile.h >= NAMED_MIN_HEIGHT_PX;
        const label = named ? "full" : roomy !== "none" && tile.w >= AMOUNT_MIN_WIDTH_PX ? "rate" : "none";
        const amount = measure === "rate" ? signedRate(sector.changeRate) : signedEok(Math.round(sector.net[measure]));
        const detail = `${sector.name} ${signedRate(sector.changeRate)}, 거래대금 ${formatEok(sector.tradeValueEok)}, 외국인 ${signedEok(Math.round(sector.net.foreign))}, 기관 ${signedEok(Math.round(sector.net.institution))}, 개인 ${signedEok(Math.round(sector.net.individual))}`;
        return (
          <button
            key={tile.code}
            type="button"
            className="mk-tile"
            data-code={tile.code}
            data-label={label}
            data-tier={sectorTileTier(tile.w, tile.h)}
            data-strong={needsStrongInk(value, range)}
            aria-label={detail}
            title={detail}
            style={{ left: tile.x, top: tile.y, width: tile.w, height: tile.h, background: rateFill(value, range) }}
            onClick={() => onPick(tile.code)}
          >
            {label === "full" && <span className="mk-tile-name">{sector.name}</span>}
            {label !== "none" && <span className="mk-tile-rate mk-num">{amount}</span>}
          </button>
        );
      })}
    </div>
  );
}
