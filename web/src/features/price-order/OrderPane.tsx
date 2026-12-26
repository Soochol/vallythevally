import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { WindowId } from "../../layout/kinds";
import { orderEntryKey } from "../../layout/windows/orderEntries";
import { AMOUNT_UNIT_WON, type PresetMode } from "../../layout/windows/orderSettings";
import { formatShares, formatWon } from "../../lib/format";
import { useLayoutStore } from "../../stores/layout";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import type { CheckPricedOrder, OrderCheckContext } from "../order/orderCheck";
import { quantityForAmount, typedQuantity } from "../order/orderRules";
import { limitPriceOf, MAX_SLACK_TENTHS, type StopLimitGate } from "../order/priceReach";
import { QuantityRow } from "../order/QuantityRow";
import { draftInput, draftQuantity, type PriceDraft, type SideView, sideView } from "./chartOrder";
import { PriceStepper } from "./PriceStepper";
import type { ChartQuote } from "./useChartQuote";

const WON_PER_MAN = 10_000;

interface PaneAccount {
  readonly present: boolean;
  readonly text: string;
  readonly aside: string;
}

export const NO_PANE_ACCOUNT: PaneAccount = { present: false, text: "주문 계좌 없음", aside: "시스템 설정에서 키 등록" };

export const buyingText = (amount: number | null): string => (amount === null ? "가능 —" : `가능 ${Math.floor(amount / WON_PER_MAN).toLocaleString("ko-KR")}만`);

export const holdingText = (holding: TradingHolding | null): string => `보유 ${formatShares(holding?.quantity ?? 0)}`;

interface Props {
  readonly cellId: WindowId;
  readonly code: string;
  readonly draft: PriceDraft;
  readonly edit: (patch: Partial<PriceDraft>) => void;
  readonly quote: ChartQuote;
  readonly krxLast: number | null;
  readonly gate: StopLimitGate;
  readonly replayLocked: boolean;
  readonly account: PaneAccount;
  readonly sessionBlock: string | null;
  readonly check: OrderCheckContext;
  readonly checkPriced: CheckPricedOrder;
  readonly hasHolding: boolean;
  readonly onPlace: (view: SideView) => void;
}

export function OrderPane({ cellId, code, draft, edit, quote, krxLast, gate, replayLocked, account, sessionBlock, check, checkPriced, hasHolding, onPlace }: Props) {
  const settings = useOrderSettings();
  const entryKey = useLayoutStore((s) => orderEntryKey(s.layout.id, cellId, code));
  const { last, bounds, rule } = quote;
  const mode = settings.presetMode;
  const buyRatio = mode === "buy" ? draft.buyRatio : null;
  const views = (["buy", "sell"] as const).map((side) =>
    sideView({ side, price: draft.price, last, krxLast, slackTenths: draft.slackTenths, quantity: draftQuantity(draft), buyRatio, rule, bounds, gate, replayLocked, hasAccount: account.present, sessionBlock, check }),
  );
  const stopped = views.find((view) => view.reach?.order.kind === "stop_limit");
  const stopLimit = stopped?.reach ? limitPriceOf(stopped.reach.order) : null;
  const buyView = views[0]!;
  const referencePrice = mode === "buy" && buyView.reach !== null ? limitPriceOf(buyView.reach.order) : draft.price;

  const remember = (quantity: number) => {
    const { prefs, rememberOrderEntry } = useUiStore.getState();
    if (prefs.orderSettings.keepLastEntry && quantity > 0) rememberOrderEntry(entryKey, { quantity, usedAt: Date.now() });
  };
  const changeMode = (presetMode: PresetMode) => {
    edit({ input: draftInput(draft), amountMan: null, buyRatio: null });
    const { prefs, setOrderSettings } = useUiStore.getState();
    setOrderSettings({ ...prefs.orderSettings, presetMode });
  };
  const changeInput = (input: string) => {
    edit({ input, amountMan: null, buyRatio: null });
    remember(typedQuantity(input));
  };
  const pickAmount = (man: number) => {
    edit({ amountMan: man, buyRatio: null });
    remember(quantityForAmount(man * AMOUNT_UNIT_WON, draft.price) ?? 0);
  };
  const stepSlack = (direction: -1 | 1) => edit({ slackTenths: Math.max(0, Math.min(MAX_SLACK_TENTHS, draft.slackTenths + direction)) });

  return (
    <>
      <div className="cpo-account">
        <span>{account.text}</span>
        <span className="num">{account.aside}</span>
      </div>
      <QuantityRow
        input={draftInput(draft)}
        mode={mode}
        buyRatio={draft.buyRatio}
        amountPresets={settings.amountPresets}
        amountPick={draft.amountMan}
        referencePrice={referencePrice}
        buying={check.buying}
        checkPriced={checkPriced}
        sellableRemaining={check.sellable}
        hasHolding={hasHolding}
        onMode={changeMode}
        onInput={changeInput}
        onBuyRatio={(ratio) => edit({ buyRatio: ratio, amountMan: null })}
        onAmountPick={pickAmount}
      />
      <div className="cpo-sides">
        {views.map((view) => (
          <button key={view.side} type="button" className="cpo-side" data-side={view.side} disabled={view.blocked} title={view.detail} onClick={() => onPlace(view)}>
            <strong>{view.label}</strong>
            <span className="num">{view.detail}</span>
          </button>
        ))}
      </div>
      <div className="cpo-slack" data-testid="chart-order-slack">
        <span>가격 여유</span>
        <span className="cpo-slack-value">
          <span className="cpo-note num">{stopLimit === null ? "" : `${formatWon(stopLimit)}까지`}</span>
          <b className="num">{(draft.slackTenths / 10).toFixed(1)}%</b>
          <PriceStepper lower="여유 줄이기" raise="여유 늘리기" disabled={stopLimit === null} onStep={stepSlack} />
        </span>
      </div>
    </>
  );
}
