import { type ChangeEvent, type FocusEvent, type KeyboardEvent, memo, type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { formatPrice } from "../../lib/format";
import { createValueStore, useStoreValue, type ValueStore } from "../../lib/valueStore";
import { FUNDING_LABEL } from "../../orders/order/funds";
import { checkOrder, NO_BUYABLE_QUANTITY_TEXT } from "./orderCheck";
import { type BuyingPower, buyQuantityForRatio, buyRatioLabel, type BuyRatioPercent, quantityForAmount, quantityForRatio, RATIO_PRESETS, resolveQuantityDisplay } from "./orderRules";
import { AMOUNT_UNIT_WON, PRESET_MODES, type PresetMode } from "../../layout/windows/orderSettings";
import { Segmented, type SegmentedOption } from "../ui/Segmented";

const EMPTY_HOVER_PRICE = createValueStore<number | null>(null);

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
  readonly referencePrice: number | null;
  readonly closeBasis?: string | null;
  readonly hoveredPrice?: ValueStore<number | null>;
  readonly buying: BuyingPower | null;
  readonly sellableRemaining: number | null;
  readonly hasHolding: boolean;
  readonly onMode: (mode: PresetMode) => void;
  readonly onInput: (input: string) => void;
  readonly onBuyRatio: (ratio: BuyRatioPercent | null) => void;
  readonly trailing?: ReactNode;
}

type PresetButton =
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
      kind: "fill",
      key: `amount:${man}`,
      label: `${man.toLocaleString("ko-KR")}만`,
      quantity,
      disabled: noPrice,
      title: noPrice ? NO_REFERENCE_PRICE_TEXT : closeBasis === null ? undefined : `${(man * AMOUNT_UNIT_WON).toLocaleString("ko-KR")}원 · ${closeText(closeBasis, referencePrice)} ${quantity.toLocaleString("ko-KR")}주`,
    };
  });
}

function buildBuyRatioButtons(referencePrice: number | null, buying: BuyingPower | null, closeBasis: string | null): PresetButton[] {
  const noPrice = referencePrice === null || !(referencePrice > 0);
  const check = checkOrder({ side: "buy", orderType: "limit", price: referencePrice, quantity: 1 }, { buying, sellable: null, nxtNotTraded: false });
  const creditBlock = check.block?.kind === "credit_ineligible" ? check.block : null;
  const maxQuantity = noPrice || creditBlock !== null ? null : check.maxQuantity;
  return RATIO_PRESETS.map(({ percent, label }) => {
    const quantity = !noPrice && buying !== null && creditBlock === null ? buyQuantityForRatio(referencePrice, buying.amount, percent) : 0;
    const title = noPrice
      ? NO_REFERENCE_PRICE_TEXT
      : buying === null
        ? NO_BUYING_POWER_TEXT
        : creditBlock !== null
          ? creditBlock.text
          : maxQuantity === 0
            ? NO_BUYABLE_QUANTITY_TEXT
            : quantity === 0
              ? `${label} 계산 결과가 1주 미만입니다`
              : closeBasis !== null
                ? `${FUNDING_LABEL[buying.funding]} 매수가능 ${label} · ${closeText(closeBasis, referencePrice)} ${quantity.toLocaleString("ko-KR")}주`
                : `${FUNDING_LABEL[buying.funding]} 매수가능 ${label} · 클릭 호가 기준 (현재가 약 ${quantity.toLocaleString("ko-KR")}주)`;
    return { kind: "buyRatio", key: `buy:${percent}`, label, percent, disabled: noPrice || buying === null || creditBlock !== null || quantity <= 0, title };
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

export const QuantityRow = memo(function QuantityRow({ input, mode, buyRatio, amountPresets, referencePrice, closeBasis = null, hoveredPrice, buying, sellableRemaining, hasHolding, onMode, onInput, onBuyRatio, trailing }: Props) {
  const field = useRef<HTMLInputElement>(null);
  const digitsBeforeCaret = useRef<number | null>(null);
  const [picked, setPicked] = useState<{ readonly mode: PresetMode; readonly key: string; readonly value: string } | null>(null);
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
    if (picked !== null) setPicked(null);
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
    setPicked(null);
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
    setPicked(null);
    onInput(String(Math.max(0, (Number(display.text) || 0) + step)));
  };
  const closeMode = closeBasis !== null;
  const wasCloseMode = useRef(closeMode);
  useLayoutEffect(() => {
    if (wasCloseMode.current === closeMode) return;
    wasCloseMode.current = closeMode;
    if (picked === null || picked.mode !== "amount" || picked.value !== input) return;
    const quantity = quantityForAmount(Number(picked.key.slice("amount:".length)) * AMOUNT_UNIT_WON, referencePrice);
    if (quantity === null || quantity <= 0) return;
    const value = String(quantity);
    setPicked({ ...picked, value });
    onInput(value);
  }, [closeMode]);
  const buttons = mode === "amount"
    ? buildAmountButtons(amountPresets, referencePrice, closeBasis)
    : mode === "buy"
      ? buildBuyRatioButtons(referencePrice, buying, closeBasis)
      : buildSellRatioButtons(sellableRemaining, hasHolding);
  const pickPreset = (button: PresetButton) => {
    if (button.kind === "buyRatio") {
      setPicked(null);
      onBuyRatio(buyRatio === button.percent ? null : button.percent);
      return;
    }
    const nextValue = String(button.quantity);
    setPicked({ mode, key: button.key, value: nextValue });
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
    <div className="od-qty" data-testid="order-quantity-row" data-preset-mode={mode}>
      <span className="od-qty-field">
        <input
          ref={field}
          className="od-qty-input"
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
        onChange={(next) => {
          setPicked(null);
          onMode(next);
        }}
      />
      <button
        type="button"
        className="od-preset-cycle"
        data-mode={mode}
        aria-label="프리셋 기준 전환"
        title="클릭해 금액·매수·매도 전환"
        onClick={() => {
          setPicked(null);
          onMode(nextPresetMode(mode));
        }}
      >
        {currentModeLabel}▾
      </button>
      <div className="od-presets" role="group" aria-label={PRESET_GROUP_LABEL[mode]}>
        {buttons.map((button) => {
          const isBuyRatio = button.kind === "buyRatio";
          const active = isBuyRatio
            ? buyRatio === button.percent
            : picked !== null && picked.mode === mode && picked.key === button.key && picked.value === input;
          return (
            <button
              key={button.key}
              type="button"
              className="od-preset"
              data-side-tone={mode === "amount" ? undefined : mode}
              data-ref-close={closeMode && mode !== "sell" ? "" : undefined}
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
