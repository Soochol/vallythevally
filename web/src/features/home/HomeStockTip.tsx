import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { formatPrice } from "../../lib/format";
import { useElementSize } from "../heatmap-page/useElementSize";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { formatAmountWon, type HomeStock } from "./homeStocks";

const ANCHOR_GAP_PX = 12;
const EDGE_GAP_PX = 12;

export interface HomeStockAnchor {
  readonly stock: HomeStock;
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

export function HomeStockTip({ anchor, width, height, children }: { readonly anchor: HomeStockAnchor; readonly width: number; readonly height: number; readonly children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useElementSize(ref);
  const [place, setPlace] = useState<{ readonly left: number; readonly top: number } | null>(null);
  const { stock, x, y, r } = anchor;

  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    const right = x + r + ANCHOR_GAP_PX;
    const left = right + box.width > width - EDGE_GAP_PX ? x - r - ANCHOR_GAP_PX - box.width : right;
    setPlace({ left: Math.max(EDGE_GAP_PX, left), top: Math.max(EDGE_GAP_PX, Math.min(height - box.height - EDGE_GAP_PX, y - box.height / 2)) });
  }, [stock.code, x, y, r, width, height, size]);

  return (
    <div
      ref={ref}
      className="home-tip"
      data-placed={place !== null}
      style={place === null ? undefined : { transform: `translate(${place.left}px, ${place.top}px)` }}
    >
      <b>{stock.name}</b>
      <span className="num">
        {stock.price !== null && `${formatPrice(stock.price, false)}원 `}
        <strong data-tone={toneOf(stock.rate)}>{signedRate(stock.rate)}</strong>
      </span>
      <small className="num">
        거래대금 {stock.approximate ? "약 " : ""}
        {formatAmountWon(stock.amountWon)}
      </small>
      {children}
    </div>
  );
}
