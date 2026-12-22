import { type CSSProperties, type PointerEvent, type ReactNode, useMemo } from "react";
import { SymbolMark } from "../../list/SymbolMark";
import { asObject, weightText } from "./etfText";
import { type FundMove, MOVE_LABEL, type MoveSide, type StockMoves } from "./stockMoves";
import { usePointerTip } from "./usePointerTip";
import { layoutWall, type WallColumn, type WallLayout } from "./wallLayout";

const MIN_NOTES_HEIGHT = 150;
const MIN_NOTES_WIDTH = 360;
const MIN_LEGEND_HEIGHT = 40;
const COLUMN_PADDING = 8;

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

function Blocks({ moves, side, column, layout, litFund }: { moves: readonly FundMove[]; side: MoveSide; column: WallColumn; layout: WallLayout; litFund: string | null }) {
  return moves.map((move, index) => {
    const top = side === "bought" ? layout.logoTop - (index + 1) * layout.blockHeight - 6 : layout.soldTop + index * layout.blockHeight;
    const place = { top: top - column.boughtTop, height: layout.blockHeight, width: layout.blockWidth, "--eb-order": index } as CSSProperties;
    return (
      <span
        key={blockKey(column.stock.code, move.fundCode)}
        className="eb-block-slot"
        data-fund={move.fundCode}
        data-side={side}
        data-lit={litFund === null ? undefined : litFund === move.fundCode}
        style={place}
      >
        <i className="eb-block-fill" data-side={side} data-strength={move.strength} />
      </span>
    );
  });
}

function Column({ column, layout, selected, litFund, onSelect }: { column: WallColumn; layout: WallLayout; selected: boolean; litFund: string | null; onSelect: (code: string) => void }) {
  const { stock, nameSide } = column;
  const count = <b data-tone={nameSide === "bought" ? "up" : "down"}>{stock[nameSide].length}</b>;
  const name = <span>{stock.name}</span>;
  const place = nameSide === "bought" ? { bottom: layout.height - column.soldBottom - COLUMN_PADDING } : { top: column.boughtTop - COLUMN_PADDING };
  return (
    <button
      type="button"
      className="eb-column"
      data-stock={stock.code}
      aria-pressed={selected}
      aria-label={`${stock.name}, 담은 ETF ${stock.bought.length}개, 덜어낸 ETF ${stock.sold.length}개`}
      data-name-side={nameSide}
      style={{ ...place, left: column.left, width: layout.columnWidth }}
      onClick={() => onSelect(stock.code)}
    >
      <span className="eb-column-name">{nameSide === "bought" ? <>{name}{count}</> : <>{count}{name}</>}</span>
      <span className="eb-column-blocks" style={{ height: column.soldBottom - column.boughtTop }}>
        <Blocks moves={stock.bought} side="bought" column={column} layout={layout} litFund={litFund} />
        <span className="eb-column-mark" style={{ top: layout.logoTop + 1 - column.boughtTop }}><SymbolMark code={stock.code} name={stock.name} size="result" /></span>
        <Blocks moves={stock.sold} side="sold" column={column} layout={layout} litFund={litFund} />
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

function TipBody({ stock, move }: WallTarget) {
  if (move === null) return <><b>{stock.name}</b><span>담은 ETF {stock.bought.length}개, 덜어낸 ETF {stock.sold.length}개</span></>;
  return (
    <>
      <b>{move.fundName}</b>
      <span>{asObject(stock.name)} {MOVE_LABEL[move.kind]}</span>
      <span>비중 {weightText(move.beforeBps)}%에서 {weightText(move.afterBps)}%로</span>
    </>
  );
}

export function BlockWall({
  stocks,
  width,
  selectedStock,
  litFund,
  notes,
  onSelectStock,
  onHoverFund,
}: {
  stocks: readonly StockMoves[];
  width: number;
  selectedStock: string | null;
  litFund: string | null;
  notes: ReactNode;
  onSelectStock: (code: string) => void;
  onHoverFund: (code: string | null) => void;
}) {
  const layout = useMemo(() => layoutWall(stocks, width), [stocks, width]);
  const stockByCode = useMemo(() => new Map(stocks.map((stock) => [stock.code, stock])), [stocks]);
  const { tip, showTip, hideTip } = usePointerTip();

  const follow = (event: PointerEvent) => {
    const target = targetOf(event, stockByCode);
    onHoverFund(target?.move?.fundCode ?? null);
    if (target === null) hideTip();
    else showTip(event, blockKey(target.stock.code, target.move?.fundCode ?? ""), () => <TipBody {...target} />);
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
          {layout.columns.map((column) => (
            <Column key={column.stock.code} column={column} layout={layout} selected={column.stock.code === selectedStock} litFund={litFund} onSelect={onSelectStock} />
          ))}
          {notesFloat && <div className="eb-notes" data-floating="true" style={{ top: layout.emptyBelow.top, width: layout.emptyBelow.width }}>{notes}</div>}
        </div>
      )}
      {!notesFloat && <div className="eb-notes">{notes}</div>}
      {tip}
    </div>
  );
}
