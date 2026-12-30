import { type ComponentProps, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { SIDE_LABEL } from "../../lib/orderSide";
import type { PriceBounds, TickRule } from "../../lib/tick";
import { checkContextOf } from "../order/orderCommand";
import { typedQuantity } from "../order/orderRules";
import { DEFAULT_SLACK_TENTHS, limitPriceOf, type ReachOrder, stopSideOf, stopWord } from "../order/priceReach";
import { QuantityRow } from "../order/QuantityRow";
import type { OrderSession } from "../order/useOrderSession";
import { useStopLimitGate } from "../order/useStopLimitGate";
import { sideView } from "./chartOrder";
import { useSessionBlock } from "./useSessionBlock";

const PASSED_TEXT = "현재가가 이미 지난 가격";

type QuantityEntry = Pick<ComponentProps<typeof QuantityRow>, "input" | "mode" | "buyRatio" | "amountPresets" | "amountPick" | "onMode" | "onInput" | "onBuyRatio" | "onAmountPick">;

interface Props extends QuantityEntry {
  readonly price: number;
  readonly last: number | null;
  readonly krxLast: number | null;
  readonly rule: TickRule;
  readonly bounds: PriceBounds;
  readonly info: SymbolInfo | undefined;
  readonly session: OrderSession;
  readonly onPlace: (side: OrderSide, reach: ReachOrder) => void;
}

function useOpenedSide(price: number, last: number | null): OrderSide | null {
  const now = last === null ? null : stopSideOf(price, last);
  const [opened, setOpened] = useState(now);
  if (opened === null && now !== null) setOpened(now);
  return opened ?? now;
}

export function SignalPane({ price, last, krxLast, rule, bounds, info, session, onPlace, ...entry }: Props) {
  const { data, accountRef, nxtNotTraded, quotes } = session;
  const gate = useStopLimitGate(session.route.capabilities);
  const sessionBlock = useSessionBlock(session, info);
  const side = useOpenedSide(price, last);
  const check = checkContextOf({ capacity: data.capacity, nxtNotTraded, quotes });
  const view = sideView({
    side: side ?? "buy", price, last, krxLast, slackTenths: DEFAULT_SLACK_TENTHS, quantity: typedQuantity(entry.input), buyRatio: entry.buyRatio,
    rule, bounds, gate, replayLocked: false, hasAccount: accountRef !== null, sessionBlock, check,
  });
  const reach = view.reach?.order.kind === "stop_limit" ? view.reach : null;
  const passed = view.reach !== null && reach === null;
  const detail = passed ? PASSED_TEXT : view.detail;
  return (
    <>
      <QuantityRow
        {...entry}
        referencePrice={entry.mode === "buy" && reach !== null ? limitPriceOf(reach.order) : price}
        buying={data.capacity.buying}
        checkPriced={session.checkPriced}
        sellableRemaining={data.capacity.sellableQuantity}
        hasHolding={session.holding !== null}
      />
      <div className="cpo-sides" data-single="">
        <button type="button" className="cpo-side" data-side={side ?? undefined} disabled={reach === null || view.blocked} title={detail} onClick={() => { if (reach !== null) onPlace(view.side, reach); }}>
          <strong>{side === null ? "매수 · 매도" : `${stopWord(side)} ${SIDE_LABEL[side]}`}</strong>
          <span className="num">{detail}</span>
        </button>
      </div>
    </>
  );
}
