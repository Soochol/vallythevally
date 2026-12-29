import { type ChangeEvent, type FocusEvent, type KeyboardEvent, memo, type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { formatPrice } from "../../lib/format";
import { createValueStore, useStoreValue, type ValueStore } from "../../lib/valueStore";
import { FUNDING_LABEL } from "../../orders/order/funds";
import { AFTER_HOURS_CLOSE_ENTRY, type CheckPricedOrder, NO_BUYABLE_QUANTITY_TEXT, type OrderBlock } from "./orderCheck";
import { type BuyingPower, buyQuantityForRatio, buyRatioLabel, type BuyRatioPercent, quantityForAmount, quantityForRatio, RATIO_PRESETS, resolveQuantityDisplay } from "./orderRules";
import { AMOUNT_UNIT_WON, PRESET_MODES, type PresetMode } from "../../layout/windows/orderSettings";
import { NO_FIT_STEPS, useRowFit } from "../ui/useRowFit";
import { Segmented, type SegmentedOption } from "../ui/Segmented";

const EMPTY_HOVER_PRICE = createValueStore<number | null>(null);

const FIT_STEPS = ["gap", "field", "unit", "tight", "scroll"] as const;

const NO_REFERENCE_PRICE_TEXT = "현재가를 아직 받지 못했습니다";
const NO_BUYING_POWER_TEXT = "주문가능 금액을 받지 못했습니다";
const NO_HOLDING_TEXT = "보유 중인 종목이 아닙니다";

const PRESET_GROUP_LABEL: Readonly<Record<PresetMode, string>> = {
  amount: "금액 프리셋",
  buy: "매수 비율 프리셋",
  sell: "매도 비율 프리셋",
};

const MODE_OPTIONS: readonly SegmentedOption<PresetMode>[] = PRESET_MODES.map(({ value, label }) => ({ value, label, tone: value === "buy" ? "up" : value === "sell" ? "down" : undefined }));

const nextPresetMode = (mode: PresetMode): PresetMode => (mode === "amount" ? "buy" : mode === "buy" ? "sell" : "amount");

interface Props {
  readonly input: string;
  readonly mode: PresetMode;
  readonly buyRatio: BuyRatioPercent | null;
  readonly amountPresets: readonly number[];
  readonly amountPick: number | null;
  readonly referencePrice: number | null;
  readonly closeBasis?: string | null;
  readonly hoveredPrice?: ValueStore<number | null>;
  readonly buying: BuyingPower | null;
  readonly checkPriced: CheckPricedOrder;
  readonly sellableRemaining: number | null;
  readonly hasHolding: boolean;
  readonly onMode: (mode: PresetMode) => void;
  readonly onInput: (input: string) => void;
  readonly onBuyRatio: (ratio: BuyRatioPercent | null) => void;
  readonly onAmountPick: (man: number) => void;
  readonly trailing?: ReactNode;
}

type PresetButton =
  | {
    readonly kind: "amount";
    readonly key: string;
    readonly label: string;
    readonly man: number;
    readonly disabled: boolean;
    readonly title: string | undefined;
  }
  | {
    readonly kind: "fill";
    readonly key: string;
    readonly label: string;
    readonly quantity: number;
    readonly disabled: boolean;
    readonly title: string | undefined;
  }
  | {
    readonly kind: "buyRatio";
    readonly key: string;
    readonly label: string;
    readonly percent: BuyRatioPercent;
    readonly disabled: boolean;
    readonly title: string | undefined;
  };

const closeText = (closeBasis: string, referencePrice: number | null): string => `${closeBasis} ${formatPrice(referencePrice ?? 0, false)}원 기준`;

function buildAmountButtons(amountPresets: readonly number[], referencePrice: number | null, closeBasis: string | null): PresetButton[] {
  const noPrice = referencePrice === null || !(referencePrice > 0);
  return amountPresets.map((man) => {
    const quantity = quantityForAmount(man * AMOUNT_UNIT_WON, referencePrice) ?? 0;
    return {
      kind: "amount",
      key: `amount:${man}`,
      label: `${man.toLocaleString("ko-KR")}만`,
      man,
      disabled: noPrice,
      title: noPrice ? NO_REFERENCE_PRICE_TEXT : closeBasis === null ? undefined : `${(man * AMOUNT_UNIT_WON).toLocaleString("ko-KR")}원 · ${closeText(closeBasis, referencePrice)} ${quantity.toLocaleString("ko-KR")}주`,
    };
  });
}

interface BuyRatioTitleInput {
  readonly label: string;
  readonly noPrice: boolean;
  readonly buying: BuyingPower | null;
  readonly refusal: OrderBlock | null;
  readonly maxQuantity: number | null;
  readonly quantity: number;
  readonly closeBasis: string | null;
  readonly referencePrice: number | null;
}

function buyRatioTitle({ label, noPrice, buying, refusal, maxQuantity, quantity, closeBasis, referencePrice }: BuyRatioTitleInput): string {
  if (noPrice) return NO_REFERENCE_PRICE_TEXT;
  if (buying === null) return NO_BUYING_POWER_TEXT;
  if (refusal !== null) return refusal.text;
  if (maxQuantity === 0) return NO_BUYABLE_QUANTITY_TEXT;
  if (quantity === 0) return `${label} 계산 결과가 1주 미만입니다`;
  const shares = quantity.toLocaleString("ko-KR");
  const funding = FUNDING_LABEL[buying.funding];
  return closeBasis === null
    ? `${funding} 매수가능 ${label} · 클릭 호가 기준 (현재가 약 ${shares}주)`
    : `${funding} 매수가능 ${label} · ${closeText(closeBasis, referencePrice)} ${shares}주`;
}

function buildBuyRatioButtons(referencePrice: number | null, buying: BuyingPower | null, checkPriced: CheckPricedOrder, closeBasis: string | null): PresetButton[] {
  const noPrice = referencePrice === null || !(referencePrice > 0);
  const check = checkPriced({ side: "buy", orderType: closeBasis === null ? "limit" : AFTER_HOURS_CLOSE_ENTRY, price: referencePrice, quantity: 1 });
  const refusal = check.block?.kind === "credit_ineligible" || check.block?.kind === "nxt_not_traded" ? check.block : null;
  const maxQuantity = noPrice || refusal !== null ? null : check.maxQuantity;
  return RATIO_PRESETS.map(({ percent, label }) => {
    const quantity = !noPrice && buying !== null && refusal === null ? buyQuantityForRatio(referencePrice, buying.amount, percent) : 0;
    const title = buyRatioTitle({ label, noPrice, buying, refusal, maxQuantity, quantity, closeBasis, referencePrice });
    return { kind: "buyRatio", key: `buy:${percent}`, label, percent, disabled: noPrice || buying === null || refusal !== null || quantity <= 0, title };
  });
}

function buildSellRatioButtons(sellableRemaining: number | null, hasHolding: boolean): PresetButton[] {
  const available = sellableRemaining !== null && sellableRemaining > 0 ? sellableRemaining : 0;
  return RATIO_PRESETS.map(({ percent, label }) => {
    const quantity = available > 0 ? quantityForRatio(available, percent) : 0;
    const title = !hasHolding
      ? NO_HOLDING_TEXT
      : available <= 0
        ? undefined
        : quantity === 0
          ? `${label} 계산 결과가 1주 미만입니다`
          : `매도가능 ${available.toLocaleString("ko-KR")}주의 ${label} · ${quantity.toLocaleString("ko-KR")}주`;
    return { kind: "fill", key: `sell:${percent}`, label, quantity, disabled: quantity <= 0, title };
  });
}

export const QuantityRow = memo(function QuantityRow({ input, mode, buyRatio, amountPresets, amountPick, referencePrice, closeBasis = null, hoveredPrice, buying, checkPriced, sellableRemaining, hasHolding, onMode, onInput, onBuyRatio, onAmountPick, trailing }: Props) {
  const row = useRef<HTMLDivElement>(null);
  useRowFit(row, trailing === undefined ? NO_FIT_STEPS : FIT_STEPS);
  const field = useRef<HTMLInputElement>(null);
  const digitsBeforeCaret = useRef<number | null>(null);
  const [pickedSell, setPickedSell] = useState<{ readonly key: string; readonly value: string } | null>(null);
  const activeHoveredPrice = useStoreValue(
    hoveredPrice ?? EMPTY_HOVER_PRICE,
    (price) => (mode === "buy" && buyRatio !== null ? price : null),
  );
  const activeBuyRatio = mode === "buy" ? buyRatio : null;
  const display = resolveQuantityDisplay({
    input,
    buyRatio: activeBuyRatio,
    buying,
    referencePrice,
    hoveredPrice: activeHoveredPrice,
  });
  useLayoutEffect(() => {
    if (digitsBeforeCaret.current === null || field.current === null) return;
    field.current.setSelectionRange(digitsBeforeCaret.current, digitsBeforeCaret.current);
    digitsBeforeCaret.current = null;
  }, [display.text]);
  const commitDisplayedAsFixed = () => {
    if (pickedSell !== null) setPickedSell(null);
    if (activeBuyRatio !== null) onInput(display.text);
  };
  const change = (event: ChangeEvent<HTMLInputElement>) => {
    const { value, selectionStart } = event.target;
    const digits = value.replace(/[^0-9]/g, "");
    const digitsBefore = value.slice(0, selectionStart ?? value.length).replace(/[^0-9]/g, "").length;
    if (
      (display.kind === "fixed" && activeBuyRatio === null && digits === input)
      || (display.kind === "buyRatio" && digits === display.text && value !== digits)
    ) {
      const target = event.target;
      queueMicrotask(() => target.setSelectionRange(digitsBefore, digitsBefore));
      return;
    }
    digitsBeforeCaret.current = digitsBefore;
    setPickedSell(null);
    onInput(digits);
  };
  const nudge = (event: KeyboardEvent<HTMLInputElement>) => {
    if (/^[0-9]$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      commitDisplayedAsFixed();
      return;
    }
    if ((event.key === "Backspace" || event.key === "Delete") && !event.altKey) {
      commitDisplayedAsFixed();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const step = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1);
    setPickedSell(null);
    onInput(String(Math.max(0, (Number(display.text) || 0) + step)));
  };
  const changeMode = (next: PresetMode) => {
    setPickedSell(null);
    onMode(next);
  };
  const buttons = mode === "amount"
    ? buildAmountButtons(amountPresets, referencePrice, closeBasis)
    : mode === "buy"
      ? buildBuyRatioButtons(referencePrice, buying, checkPriced, closeBasis)
      : buildSellRatioButtons(sellableRemaining, hasHolding);
  const pickPreset = (button: PresetButton) => {
    if (button.kind === "buyRatio") {
      onBuyRatio(buyRatio === button.percent ? null : button.percent);
      return;
    }
    if (button.kind === "amount") {
      onAmountPick(button.man);
      return;
    }
    const nextValue = String(button.quantity);
    setPickedSell({ key: button.key, value: nextValue });
    onInput(nextValue);
  };
  const selectAllOnFocus = (event: FocusEvent<HTMLInputElement>) => {
    event.currentTarget.select();
  };
  const selectAllOnClick = (event: MouseEvent<HTMLInputElement>) => {
    const target = event.currentTarget;
    if (target.selectionStart === target.selectionEnd) target.select();
  };
  const ratioTitle = display.kind === "buyRatio" && activeBuyRatio !== null
    ? `매수 ${buyRatioLabel(activeBuyRatio)} · ${display.source === "hover" ? "호버 호가" : closeBasis ?? "현재가"} ${formatPrice(display.price, false)}원 기준 ${display.quantity.toLocaleString("ko-KR")}주 · 직접 입력하면 고정 수량으로 전환`
    : undefined;
  const currentModeLabel = PRESET_MODES.find((option) => option.value === mode)!.label;
  return (
    <div ref={row} className="od-qty" data-testid="order-quantity-row" data-preset-mode={mode}>
      <span className="od-qty-field">
        <input
          ref={field}
          className="od-qty-input"
          data-private=""
          data-ratio-active={display.kind === "buyRatio" ? "" : undefined}
          data-ratio-source={display.kind === "buyRatio" ? display.source : undefined}
          data-ratio-zero={display.kind === "buyRatio" && display.quantity === 0 ? "" : undefined}
          title={ratioTitle}
          aria-label="수량"
          inputMode="numeric"
          autoComplete="off"
          value={display.text}
          onChange={change}
          onKeyDown={nudge}
          onPaste={commitDisplayedAsFixed}
          onFocus={selectAllOnFocus}
          onClick={selectAllOnClick}
        />
        <span className="od-qty-unit" aria-hidden="true">주</span>
      </span>
      <Segmented
        label="프리셋 기준"
        mode="pressed"
        size="sm"
        variant="plain"
        arrowKeys={false}
        className="od-preset-mode"
        options={MODE_OPTIONS}
        value={mode}
        onChange={changeMode}
      />
      <button
        type="button"
        className="od-preset-cycle"
        data-mode={mode}
        aria-label="프리셋 기준 전환"
        title="클릭해 금액·매수·매도 전환"
        onClick={() => changeMode(nextPresetMode(mode))}
      >
        {currentModeLabel}
      </button>
      <div className="od-presets" role="group" aria-label={PRESET_GROUP_LABEL[mode]}>
        {buttons.map((button) => {
          const isBuyRatio = button.kind === "buyRatio";
          const active = button.kind === "buyRatio"
            ? buyRatio === button.percent
            : button.kind === "amount"
              ? amountPick === button.man
              : pickedSell !== null && pickedSell.key === button.key && pickedSell.value === input;
          return (
            <button
              key={button.key}
              type="button"
              className="od-preset"
              data-side-tone={mode === "amount" ? undefined : mode}
              aria-pressed={isBuyRatio ? active : undefined}
              data-picked={active ? "" : undefined}
              disabled={button.disabled}
              title={button.title}
              onClick={() => pickPreset(button)}
            >
              {button.label}
            </button>
          );
        })}
      </div>
      {trailing}
    </div>
  );
});
