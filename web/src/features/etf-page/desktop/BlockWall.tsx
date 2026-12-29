import { type CSSProperties, type PointerEvent, type ReactNode, useMemo } from "react";
import { SlidingPlate } from "../../overlay/PagePlate";
import { SymbolMark } from "../../list/SymbolMark";
import { aboutWon, weightText } from "./etfText";
import { type MarketCaps, moveWon, sideWon } from "./moveAmounts";
import { type FundMove, MOVE_LABEL, type MoveSide, type StockMoves } from "./stockMoves";
import { TipRow, TipText, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";
import { layoutWall, type PlacedBlock, type WallColumn, type WallLayout } from "./wallLayout";
import { object } from "../../../lib/josa";

const MIN_NOTES_HEIGHT = 150;
const MIN_NOTES_WIDTH = 360;
const MIN_LEGEND_HEIGHT = 40;
const COLUMN_PADDING = 8;
const MIN_DOTTED_HEIGHT = 9;

export type WallMeasure = "funds" | "won";

const LEGEND: readonly { side: MoveSide; strength: number; text: string }[] = [
  { side: "bought", strength: 4, text: "새로 담음" },
  { side: "bought", strength: 3, text: "크게 늘림" },
  { side: "bought", strength: 2, text: "늘림" },
  { side: "bought", strength: 1, text: "조금 늘림" },
  { side: "sold", strength: 4, text: "모두 덜어냄" },
  { side: "sold", strength: 3, text: "크게 줄임" },
  { side: "sold", strength: 2, text: "줄임" },
  { side: "sold", strength: 1, text: "조금 줄임" },
];

const blockKey = (stockCode: string, fundCode: string): string => `${stockCode}/${fundCode}`;

function WallLegend({ floating }: { floating: boolean }) {
  return (
    <ul className="eb-legend" data-floating={floating}>
      {LEGEND.map(({ side, strength, text }) => (
        <li key={text}><i className="eb-block-fill" data-side={side} data-strength={strength} />{text}</li>
      ))}
    </ul>
  );
}

function Blocks({ blocks, side, column, layout, litFund }: { blocks: readonly PlacedBlock[]; side: MoveSide; column: WallColumn; layout: WallLayout; litFund: string | null }) {
  return blocks.map(({ move, top, height }, index) => {
    const place = { top, height, width: layout.blockWidth, "--eb-order": index } as CSSProperties;
    return (
      <span
        key={blockKey(column.stock.code, move.fundCode)}
        className="eb-block-slot"
        data-fund={move.fundCode}
        data-side={side}
        data-lit={litFund === null ? undefined : litFund === move.fundCode}
        style={place}
      >
        <i className="eb-block-fill" data-side={side} data-strength={move.strength} data-thin={height < MIN_DOTTED_HEIGHT} />
      </span>
    );
  });
}

interface ColumnWords {
  readonly value: string;
  readonly label: string;
}

function columnWords(stock: StockMoves, side: MoveSide, measure: WallMeasure, caps: MarketCaps): ColumnWords {
  if (measure === "funds") return { value: String(stock[side].length), label: `${stock.name}, 담은 ETF ${stock.bought.length}개, 덜어낸 ETF ${stock.sold.length}개` };
  const [bought, sold] = [sideWon(stock, "bought", caps), sideWon(stock, "sold", caps)];
  return { value: aboutWon(bought - sold).replace(/원$/, ""), label: `${stock.name}, 담은 금액 약 ${aboutWon(bought)}, 덜어낸 금액 약 ${aboutWon(sold)}` };
}

function Column({ column, words, layout, selected, faded, litFund, onSelect }: { column: WallColumn; words: ColumnWords; layout: WallLayout; selected: boolean; faded: boolean; litFund: string | null; onSelect: (code: string) => void }) {
  const { stock, nameSide } = column;
  const count = <b data-tone={nameSide === "bought" ? "up" : "down"}>{words.value}</b>;
  const name = <span>{stock.name}</span>;
  const place = nameSide === "bought" ? { bottom: layout.height - column.soldBottom - COLUMN_PADDING } : { top: column.boughtTop - COLUMN_PADDING };
  return (
    <button
      type="button"
      className="eb-column"
      data-stock={stock.code}
      aria-pressed={selected}
      aria-label={words.label}
      data-faded={faded || undefined}
      data-name-side={nameSide}
      style={{ ...place, left: column.left, width: layout.columnWidth }}
      onClick={() => onSelect(stock.code)}
    >
      <span className="eb-column-name">{nameSide === "bought" ? <>{name}{count}</> : <>{count}{name}</>}</span>
      <span className="eb-column-blocks" style={{ height: column.soldBottom - column.boughtTop }}>
        <Blocks blocks={column.bought} side="bought" column={column} layout={layout} litFund={litFund} />
        <span className="eb-column-mark" style={{ top: layout.logoTop + 1 - column.boughtTop }}><SymbolMark code={stock.code} name={stock.name} size="result" /></span>
        <Blocks blocks={column.sold} side="sold" column={column} layout={layout} litFund={litFund} />
      </span>
    </button>
  );
}

interface WallTarget {
  readonly stock: StockMoves;
  readonly move: FundMove | null;
}

function targetOf(event: PointerEvent, stocks: ReadonlyMap<string, StockMoves>): WallTarget | null {
  if (!(event.target instanceof Element)) return null;
  const stock = stocks.get(event.target.closest<HTMLElement>("[data-stock]")?.dataset.stock ?? "");
  if (stock === undefined) return null;
  const slot = event.target.closest<HTMLElement>("[data-fund]")?.dataset;
  const moves = slot?.side === "sold" ? stock.sold : stock.bought;
  return { stock, move: slot === undefined ? null : (moves.find((move) => move.fundCode === slot.fund) ?? null) };
}

function TipBody({ stock, move, won }: WallTarget & { won: number | null }) {
  if (move === null) return <><TipTitle>{stock.name}</TipTitle><TipRow name="담은 ETF">{stock.bought.length}개</TipRow><TipRow name="덜어낸 ETF">{stock.sold.length}개</TipRow></>;
  return (
    <>
      <TipTitle>{move.fundName}</TipTitle>
      <TipText>{object(stock.name)} {MOVE_LABEL[move.kind]}</TipText>
      <TipRow name="비중">{weightText(move.beforeBps)}%에서 {weightText(move.afterBps)}%로</TipRow>
      {won !== null && <TipRow name="금액">약 {aboutWon(won)}</TipRow>}
    </>
  );
}

export function BlockWall({
  stocks,
  measure,
  caps,
  keptStocks,
  width,
  selectedStock,
  litFund,
  notes,
  onSelectStock,
  onHoverFund,
}: {
  stocks: readonly StockMoves[];
  measure: WallMeasure;
  caps: MarketCaps;
  keptStocks: ReadonlySet<string> | null;
  width: number;
  selectedStock: string | null;
  litFund: string | null;
  notes: ReactNode;
  onSelectStock: (code: string) => void;
  onHoverFund: (code: string | null) => void;
}) {
  const layout = useMemo(() => layoutWall(stocks, width, measure === "won" ? (move) => moveWon(move, caps) ?? 0 : null), [stocks, width, measure, caps]);
  const stockByCode = useMemo(() => new Map(stocks.map((stock) => [stock.code, stock])), [stocks]);
  const { tip, showTip, hideTip } = usePointerTip();

  const follow = (event: PointerEvent) => {
    const target = targetOf(event, stockByCode);
    onHoverFund(target?.move?.fundCode ?? null);
    if (target === null) hideTip();
    else showTip(event, blockKey(target.stock.code, target.move?.fundCode ?? ""), () => <TipBody {...target} won={target.move === null ? null : moveWon(target.move, caps)} />);
  };
  const leave = () => {
    hideTip();
    onHoverFund(null);
  };

  const legendFloats = layout !== null && layout.emptyAbove.height > MIN_LEGEND_HEIGHT;
  const notesFloat = layout !== null && layout.emptyBelow.height > MIN_NOTES_HEIGHT && layout.emptyBelow.width > MIN_NOTES_WIDTH;
  return (
    <div className="eb-stage">
      <WallLegend floating={legendFloats} />
      {layout !== null && (
        <div className="eb-wall" role="group" aria-label="종목마다 담은 ETF와 덜어낸 ETF" style={{ height: layout.height }} onPointerMove={follow} onPointerLeave={leave}>
          <SlidingPlate soft />
          {layout.columns.map((column) => (
            <Column key={column.stock.code} column={column} words={columnWords(column.stock, column.nameSide, measure, caps)} faded={keptStocks !== null && !keptStocks.has(column.stock.code)} layout={layout} selected={column.stock.code === selectedStock} litFund={litFund} onSelect={onSelectStock} />
          ))}
          {notesFloat && <div className="eb-notes" data-floating="true" style={{ top: layout.emptyBelow.top, width: layout.emptyBelow.width }}>{notes}</div>}
        </div>
      )}
      {!notesFloat && <div className="eb-notes">{notes}</div>}
      {tip}
    </div>
  );
}
