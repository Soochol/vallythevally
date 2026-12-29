import { useMemo, useRef } from "react";
import type { EtfHolding } from "../../../api/generated/EtfHolding";
import { needsStrongInk, rateFill } from "../../../lib/heat/colors";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { squarify } from "../etfModel";
import { signedText, toneOf, weightText } from "./etfText";
import { type HoldingMove, type MoveStrength, sideOf } from "./stockMoves";
import type { DayRates } from "./useDayRates";
import { TipNote, TipRow, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";

export type TreemapLens = "day" | "moves";

const COLOR_RANGE = 8;
const MOVE_COLOR: Readonly<Record<MoveStrength, number>> = { 1: 2, 2: 4, 3: 8, 4: 8 };
const TILE_GAP = 2;
const MIN_NAME_SIZE = 12;
const MAX_NAME_SIZE = 28;
const AREA_PER_NAME_SIZE = 7.5;
const NAME_LETTER_WIDTH = 0.98;
const MIN_NAME_HEIGHT = 18;
const NAME_LINE_HEIGHT = 1.25;
const MIN_VALUE_WIDTH = 50;
const VALUE_ROOM = 20;

interface TileName {
  readonly size: number;
  readonly lines: 1 | 2;
}

function fitName(name: string, width: number, height: number): TileName | null {
  const wanted = Math.min(MAX_NAME_SIZE, Math.max(MIN_NAME_SIZE, Math.sqrt(width * height) / AREA_PER_NAME_SIZE));
  const oneLine = Math.min(wanted, width / (name.length * NAME_LETTER_WIDTH));
  if (oneLine >= MIN_NAME_SIZE) return height >= MIN_NAME_HEIGHT ? { size: oneLine, lines: 1 } : null;
  const lettersPerLine = Math.floor(width / (MIN_NAME_SIZE * NAME_LETTER_WIDTH));
  return lettersPerLine * 2 >= name.length && height >= MIN_NAME_HEIGHT * 2 ? { size: MIN_NAME_SIZE, lines: 2 } : null;
}

interface TileValue {
  readonly color: number;
  readonly text: string;
}

function valueOf(holding: EtfHolding, lens: TreemapLens, rate: number | undefined, move: HoldingMove | undefined): TileValue {
  if (lens === "day") return rate === undefined ? { color: 0, text: "등락 없음" } : { color: rate, text: `${signedText(rate)}%` };
  if (move === undefined) return { color: 0, text: `${weightText(holding.weightBps)}%` };
  return {
    color: MOVE_COLOR[move.strength] * (sideOf(move.kind) === "bought" ? 1 : -1),
    text: move.kind === "added" ? "새로 담음" : `${weightText(move.beforeBps)} → ${weightText(move.afterBps)}`,
  };
}

export function FundTreemap({
  holdings,
  day,
  moves,
  comparedDays,
  lens,
  onOpenStock,
}: {
  holdings: readonly EtfHolding[];
  day: DayRates;
  moves: ReadonlyMap<string, HoldingMove>;
  comparedDays: number;
  lens: TreemapLens;
  onOpenStock: (code: string) => void;
}) {
  const map = useRef<HTMLDivElement>(null);
  const { w: width, h: height } = useElementSize(map);
  const { tip, showTip, hideTip } = usePointerTip();
  const byCode = useMemo(() => new Map(holdings.map((holding) => [holding.code, holding])), [holdings]);
  const tiles = useMemo(() => squarify(holdings.map((holding) => ({ key: holding.code, weight: holding.weightBps })), width, height), [holdings, width, height]);
  return (
    <div ref={map} className="eb-map" role="group" aria-label="구성 종목 트리맵">
      {tiles.map((tile) => {
        const holding = byCode.get(tile.key)!;
        const rate = day.rates.get(holding.code);
        const move = moves.get(holding.code);
        const { color, text } = valueOf(holding, lens, rate, move);
        const innerWidth = Math.max(0, tile.width - TILE_GAP);
        const innerHeight = Math.max(0, tile.height - TILE_GAP);
        const name = fitName(holding.name, innerWidth, innerHeight);
        const valueShown = name !== null && innerWidth > MIN_VALUE_WIDTH && innerHeight > name.size * name.lines * NAME_LINE_HEIGHT + VALUE_ROOM;
        return (
          <button
            key={holding.code}
            type="button"
            className="eb-tile"
            data-code={holding.code}
            data-strong={needsStrongInk(color, COLOR_RANGE)}
            aria-label={`${holding.name} 비중 ${weightText(holding.weightBps)}%, ${text}`}
            style={{ left: tile.x, top: tile.y, width: innerWidth, height: innerHeight, background: rateFill(color, COLOR_RANGE) }}
            onClick={() => {
              hideTip();
              onOpenStock(holding.code);
            }}
            onPointerMove={(event) => showTip(event, `${lens}/${holding.code}`, () => (
              <>
                <TipTitle>{holding.name}</TipTitle>
                <TipRow name="비중">{(holding.weightBps / 100).toFixed(2)}%</TipRow>
                {rate !== undefined && <TipRow name={day.dayName} tone={toneOf(rate)}>{signedText(rate)}%</TipRow>}
                {move !== undefined && <TipRow name={`${comparedDays}일 사이`}>{weightText(move.beforeBps)}%에서 {weightText(move.afterBps)}%로</TipRow>}
                <TipNote>누르면 이 종목을 담은 ETF를 봅니다</TipNote>
              </>
            ))}
            onPointerLeave={hideTip}
          >
            {name !== null && <b data-lines={name.lines} style={{ fontSize: name.size }}>{holding.name}</b>}
            {valueShown && <span>{text}</span>}
          </button>
        );
      })}
      {tip}
    </div>
  );
}
