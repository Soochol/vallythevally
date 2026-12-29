import { type RefObject, useRef } from "react";
import { formatPrice } from "../../lib/format";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { TipDrop, type TipDropHandle } from "../overlay/TipDrop";
import { circleRect } from "../overlay/tipPlace";
import { formatAmountWon, type HomeStock } from "./homeStocks";
import { HomeThemeReasons } from "./HomeThemeReasons";

export interface HomeStockAnchor {
  readonly stock: HomeStock;
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

export function HomeStockTip({ anchor, frame, withReasons = false }: { readonly anchor: HomeStockAnchor; readonly frame: RefObject<Element | null>; readonly withReasons?: boolean }) {
  const tip = useRef<TipDropHandle>(null);
  const { stock, x, y, r } = anchor;
  const anchorRect = () => {
    const box = frame.current?.getBoundingClientRect();
    return box && circleRect(box.left + x, box.top + y, r);
  };
  return (
    <TipDrop ref={tip} anchor={anchorRect} placement="right-center" contentKey={stock.code}>
      <TipTitle>{stock.name}</TipTitle>
      {stock.price !== null && <TipRow name="현재가">{formatPrice(stock.price, false)}원</TipRow>}
      <TipRow name="등락률" tone={toneOf(stock.rate)}>{signedRate(stock.rate)}</TipRow>
      <TipRow name="거래대금">{stock.approximate ? "약 " : ""}{formatAmountWon(stock.amountWon)}</TipRow>
      {withReasons && <HomeThemeReasons key={stock.code} symbol={stock.code} onRendered={() => tip.current?.place()} />}
    </TipDrop>
  );
}
