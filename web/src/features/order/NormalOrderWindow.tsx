import { useWindowHeadSlot, WindowHeadOr } from "../workspace/windowHeadSlot";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { WindowId } from "../../layout/kinds";
import { orderEntryKey } from "../../layout/windows/orderEntries";
import { AMOUNT_UNIT_WON } from "../../layout/windows/orderSettings";
import { stepPrice } from "../../lib/tick";
import { formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { useStableCallback } from "../../lib/useStableCallback";
import { priceKindSupported, supportedRoutes } from "../../orders/order/orderCapabilities";
import { ordersRuntime } from "../../orders/start";
import { useLayoutStore } from "../../stores/layout";
import { matchesPricePick, usePricePickStore } from "../../stores/pricePick";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import { useBookReplayOrderLockPlaying } from "../book-replay/useBookReplay";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { SymbolTags } from "../market-window/SymbolTags";
import { StockSymbolGate, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useInfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { CloseIcon } from "../../ui/icons";
import { EmptyState } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";
import { AccountLabel } from "./AccountPicker";
import { formatFillTime, type ProfitUnit, toggledUnit } from "./holdingSummary";
import { BuyableChip, HoldingSummary } from "./HoldingSummary";
import { amountForPreset, buildPriceChips, describeExecutionHint, NORMAL_RATIO_PRESETS, type NormalPresetMode, parsePositiveDigits, roundPriceToTick } from "./normalOrderRules";
import { AFTER_HOURS_CLOSE_ENTRY, fillPrice, type OrderBlock, type OrderEntryType } from "./orderCheck";
import { OrderConfirm } from "./OrderConfirm";
import { OrderLockBand } from "./OrderLockBand";
import { isAmendableOrder, openOrderPriceText, orderSideLabel, typedQuantity } from "./orderRules";
import { OrderSettingsPopover } from "./OrderSettingsPopover";
import { type AfterHoursOrderGate, afterHoursButtonText, afterHoursHintOf, afterHoursName, afterHoursPriceHint, afterHoursTypeTitle, closePriceOf } from "./afterHoursOrder";
import { afterHoursGateNow, useAfterHoursOrderGate } from "./useAfterHoursOrderGate";
import { OrderStatusBar } from "./OrderStatusBar";
import { ReplayLockRow } from "./ReplayLockRow";
import { UnresolvedOrders } from "./UnresolvedOrders";
import { type OrderSessionAccount, useOrderSession, useOrderSessionAccount } from "./useOrderSession";
import "./normalOrder.css";

interface SubmitTextInput {
  readonly shutTitle: string | null;
  readonly afterHoursOpen: Extract<AfterHoursOrderGate, { kind: "open" }> | null;
  readonly block: OrderBlock | null;
  readonly entryType: OrderEntryType;
  readonly sideLabel: string;
  readonly quantity: number;
  readonly estimatedWon: number;
}

function submitText({ shutTitle, afterHoursOpen, block, entryType, sideLabel, quantity, estimatedWon }: SubmitTextInput): string {
  if (shutTitle !== null) return shutTitle;
  if (block !== null) return block.label;
  if (afterHoursOpen !== null) return afterHoursButtonText(afterHoursOpen.session, sideLabel, quantity, estimatedWon);
  const shares = `${sideLabel} ${quantity.toLocaleString("ko-KR")}주`;
  return entryType === "limit" ? `${shares} · ${estimatedWon.toLocaleString("ko-KR")}원` : `${shares} · ${entryType === "market" ? "시장가" : "최유리"}`;
}

type MainTab = "buy" | "sell" | "open";
type OpenFilter = "symbol" | "all";

const DEFAULT_ORDER_QUANTITY = 10;
const PRICE_FLASH_MS = 280;

interface EntryKeys {
  readonly step: (direction: 1 | -1) => void;
  readonly enter: () => void;
}

const onEntryKeys = ({ step, enter }: EntryKeys) => (event: KeyboardEvent<HTMLInputElement>): void => {
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    step(event.key === "ArrowUp" ? 1 : -1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (!event.repeat) enter();
  }
};

const ignoreHeldEnter = (event: KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key === "Enter" && event.repeat) event.preventDefault();
};

const ORDER_TYPES: readonly { readonly value: OrderEntryType; readonly label: string }[] = [
  { value: "limit", label: "지정가" },
  { value: "market", label: "시장가" },
  { value: "best_limit", label: "최유리" },
  { value: AFTER_HOURS_CLOSE_ENTRY, label: "시간외" },
];

function NormalOrderBody({
  id,
  code,
  account,
}: {
  id: WindowId;
  code: SymbolCode;
  account: OrderSessionAccount;
}) {
  const settings = useOrderSettings();
  const setSettings = useUiStore((s) => s.setOrderSettings);
  const windowLink = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const infoPager = useInfoPager();
  const market = useLadderMarket(code, infoPager, settings.skipSpreadGap, id, { pollWhileCut: account.access.open });
  const { replayLocked, bounds, tickRule, symbolInfo } = market;
  const replayPlaying = useBookReplayOrderLockPlaying(code, id);

  const entryKey = useLayoutStore((s) => orderEntryKey(s.layout.id, id, code));
  const [kept] = useState(() => {
    const { prefs } = useUiStore.getState();
    return prefs.orderSettings.keepLastEntry ? prefs.orderEntries[entryKey] ?? null : null;
  });

  const [tab, setTab] = useState<MainTab>("buy");
  const [entryType, setEntryType] = useState<OrderEntryType>("limit");
  const [price, setPrice] = useState<number>(0);
  const [priceEdited, setPriceEdited] = useState(false);
  const [qtyInput, setQtyInput] = useState(kept === null ? String(DEFAULT_ORDER_QUANTITY) : String(kept.quantity));
  const [presetMode, setPresetMode] = useState<NormalPresetMode>("ratio");
  const [activeRatio, setActiveRatio] = useState<number | null>(null);
  const [openFilter, setOpenFilter] = useState<OpenFilter>("symbol");
  const [editingOrderNo, setEditingOrderNo] = useState<string | null>(null);
  const [editingPrice, setEditingPrice] = useState(0);
  const [profitUnit, setProfitUnit] = useState<ProfitUnit>("won");
  const [flashing, setFlashing] = useState(false);
  const qtyInputRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPickSeq = useRef<number>(usePricePickStore.getState().lastPick?.seq ?? 0);

  const quantity = typedQuantity(qtyInput);
  const session = useOrderSession(account, { id, code, market, entry: { quantity } });
  const { choice, route, access, funding, data, holding, sellOrdered, canOrder, commands, accountRef, accountText, referencePrice, nxtNotTraded, quotes, exitReplay } = session;
  const { ask1, bid1 } = quotes;

  useEffect(() => {
    if (!priceEdited && referencePrice !== null && referencePrice > 0) {
      setPrice(referencePrice);
    }
  }, [priceEdited, referencePrice]);

  useEffect(() => () => {
    if (flashTimer.current !== null) clearTimeout(flashTimer.current);
  }, []);

  const triggerFlash = useCallback(() => {
    setFlashing(true);
    if (flashTimer.current !== null) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashing(false), PRICE_FLASH_MS);
  }, []);

  const lastPick = usePricePickStore((s) => s.lastPick);
  useEffect(() => {
    if (lastPick === null || lastPick.seq === lastPickSeq.current) return;
    lastPickSeq.current = lastPick.seq;
    if (!matchesPricePick(lastPick, { symbol: code, link: windowLink })) return;
    if (tab === "open" && editingOrderNo !== null) {
      setEditingPrice(lastPick.price);
      triggerFlash();
      return;
    }
    setEntryType("limit");
    setPrice(lastPick.price);
    setPriceEdited(true);
    triggerFlash();
  }, [lastPick, windowLink, code, tab, editingOrderNo, triggerFlash]);

  const afterHoursGate = useAfterHoursOrderGate(route.capabilities);
  const isAfterHours = entryType === AFTER_HOURS_CLOSE_ENTRY;
  const afterHoursOpen = isAfterHours && afterHoursGate.kind === "open" ? afterHoursGate : null;
  const afterHoursShut = isAfterHours && afterHoursOpen === null;
  const closePrice = afterHoursOpen === null ? null : closePriceOf(afterHoursOpen.session, { previousClose: market.feed.previousClose, krxClose: market.krxClose });
  const sellable = data.capacity.sellableQuantity;
  const side: OrderSide = tab === "sell" ? "sell" : "buy";
  const isLimit = entryType === "limit";
  const isMarket = entryType === "market";
  const enteredPrice = isAfterHours ? closePrice : isLimit ? price : null;
  const effectivePrice = fillPrice(side, entryType, enteredPrice, quotes);
  const estimatedWon = effectivePrice > 0 && quantity > 0 ? effectivePrice * quantity : 0;
  const { check: checkEntry } = session;
  const check = useMemo(() => checkEntry({ side, orderType: entryType, price: enteredPrice, quantity }), [checkEntry, side, entryType, enteredPrice, quantity]);

  const executionHint = useMemo(
    () => entryType === AFTER_HOURS_CLOSE_ENTRY
      ? { text: afterHoursHintOf(afterHoursGate), tone: "flat" as const }
      : describeExecutionHint({ side, orderType: entryType, price, lastPrice: referencePrice, ask1, bid1 }),
    [entryType, afterHoursGate, side, price, referencePrice, ask1, bid1],
  );

  const priceChips = useMemo(
    () => buildPriceChips({ side, ask1, bid1, lastPrice: referencePrice, holdingAvg: holding?.averagePrice ?? null }),
    [side, ask1, bid1, referencePrice, holding?.averagePrice],
  );

  const toggleProfitUnit = useCallback(() => setProfitUnit(toggledUnit), []);
  const fillSellQuantity = useStableCallback((value: string) => {
    setTab("sell");
    setActiveRatio(null);
    setQtyInput(value);
  });

  const changeQty = (next: number) => {
    const safe = Math.max(0, Math.floor(next));
    setActiveRatio(null);
    setQtyInput(safe > 0 ? String(safe) : "");
  };

  const steppedPrice = (from: number, direction: 1 | -1): number =>
    Math.max(bounds.lower ?? 1, Math.min(bounds.upper ?? Number.MAX_SAFE_INTEGER, stepPrice(from, direction, tickRule)));
  const stepEntryPrice = (direction: 1 | -1) => {
    if (!(price > 0)) return;
    setPriceEdited(true);
    setPrice(steppedPrice(price, direction));
  };
  const stepAmendPrice = (direction: 1 | -1) => setEditingPrice((prev) => steppedPrice(prev, direction));
  const applyAmend = (order: TradingOpenOrder) => {
    const next = editingPrice > 0 ? roundPriceToTick(editingPrice, bounds, tickRule) : 0;
    if (!canOrder || next <= 0 || next === order.price) return;
    commands.modifyOrders(order.side, order.price, [order], next);
    setEditingOrderNo(null);
  };
  const focusQuantity = () => {
    qtyInputRef.current?.focus();
    qtyInputRef.current?.select();
  };

  const submitOrder = () => {
    if (entryType !== AFTER_HOURS_CLOSE_ENTRY) {
      commands.placeTyped({ side, orderType: entryType, price: enteredPrice, quantity });
      return;
    }
    const now = afterHoursGateNow(route.capabilities);
    if (now.kind === "open") commands.placeAfterHours(side, { session: now.session, closePrice: closePriceOf(now.session, { previousClose: market.feed.previousClose, krxClose: market.krxClose }), fillsFrom: now.fillsFrom });
  };

  const pressedChip = isLimit ? (priceChips.find((chip) => chip.key === "last" && chip.price === price) ?? priceChips.find((chip) => chip.price === price))?.key ?? null : null;
  const ratioBase = check.maxQuantity ?? 0;

  const filteredOpenOrders = useMemo(
    () => (openFilter === "symbol" ? data.openOrders.filter((o) => o.code === code) : data.openOrders),
    [data.openOrders, openFilter, code],
  );
  const symbolOpenGroups = useMemo(
    () => [...data.groups.values(), ...data.stopGroups.values()].filter((g) => g.orders.length > 0),
    [data.groups, data.stopGroups],
  );
  const symbolAfterHoursOrders = useMemo(
    () => [...data.afterHoursGroups.values()].flatMap((g) => g.orders),
    [data.afterHoursGroups],
  );

  const titledByHead = useWindowHeadSlot(id, "inline") !== null;
  const sideLabel = orderSideLabel(side, funding === "credit");
  const ctaDisabled = !canOrder || afterHoursShut || check.block !== null;
  const ctaText = submitText({ shutTitle: afterHoursShut ? afterHoursTypeTitle(afterHoursGate) : null, afterHoursOpen, block: check.block, entryType, sideLabel, quantity, estimatedWon });

  return (
    <div className="no-win" data-testid="normal-order-window" data-symbol={code} data-venue={route.venue} data-writable={canOrder ? "" : undefined}>
      <OrderLockBand broker={choice.current?.broker ?? null} />
      {access.reason && (
        <div className="od-gate" role="status" data-testid="normal-order-gate">
          <span>{access.reason}</span>
          <button type="button" className="od-link" onClick={() => openSystemSettings("kiwoom")}>시스템 설정 열기</button>
        </div>
      )}
      {titledByHead ? (
        <>
          <WindowHeadOr windowId={id} slot="info">
            {route.mock && <span className="win-tag od-env" data-tone="accent">모의투자</span>}
            <AccountLabel choice={choice} maskAccount={settings.maskAccount} onPick={session.pickAccount} />
          </WindowHeadOr>
          <WindowHeadOr windowId={id} slot="inline">
            <OrderSettingsPopover settings={settings} venue={route.venue} routes={supportedRoutes(route.capabilities)} mock={route.mock} nxtNotTraded={nxtNotTraded} onChange={setSettings} account={{ choice, onPick: session.pickAccount }} />
          </WindowHeadOr>
        </>
      ) : (
        <div className="no-account-bar">
          <span className="no-head-inline">
            <InlineSymbolInput windowId={id} code={code} name={symbolInfo?.name ?? null} className="mw-head-name" testId="normal-order-symbol-name" />
            <SymbolTags symbol={symbolInfo ?? null} testIdPrefix="normal-order-symbol" />
            {route.mock && <span className="win-tag od-env" data-tone="accent">모의투자</span>}
          </span>
          <span className="no-trailing">
            <AccountLabel choice={choice} maskAccount={settings.maskAccount} onPick={session.pickAccount} />
            <OrderSettingsPopover settings={settings} venue={route.venue} routes={supportedRoutes(route.capabilities)} mock={route.mock} nxtNotTraded={nxtNotTraded} onChange={setSettings} />
          </span>
        </div>
      )}
      <div className="no-summary-row">
        <HoldingSummary holding={holding} sellOrdered={sellOrdered} unit={profitUnit} onUnit={toggleProfitUnit} onFill={fillSellQuantity} />
        <BuyableChip account={accountRef} accountText={accountText} balance={data.balance} orderable={data.orderable} funding={funding} credit={data.credit} buyableProblem={data.buyableProblem} />
      </div>
      {replayLocked && <ReplayLockRow playing={replayPlaying} onExit={exitReplay} />}
      <div className="no-tabs" role="tablist" aria-label="일반주문 탭">
        <button type="button" role="tab" className="no-tab" data-tab="buy" data-testid="normal-order-tab-buy" aria-selected={tab === "buy"} onClick={() => setTab("buy")}>매수</button>
        <button type="button" role="tab" className="no-tab" data-tab="sell" data-testid="normal-order-tab-sell" aria-selected={tab === "sell"} onClick={() => setTab("sell")}>매도</button>
        <button type="button" role="tab" className="no-tab" data-tab="open" data-testid="normal-order-tab-open" aria-selected={tab === "open"} onClick={() => setTab("open")}>
          미체결 <span className="no-tab-count num" data-private="" data-testid="normal-order-open-count">{data.openOrders.length}</span>
        </button>
      </div>

      <div className="no-body">
        {tab !== "open" ? (
          <div className="no-form">
            <div className="no-field">
              <div className="no-seg" data-four="" role="group" aria-label="주문 유형">
                {ORDER_TYPES.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="no-seg-btn"
                    data-testid={`normal-order-type-${option.value}`}
                    aria-pressed={entryType === option.value}
                    disabled={option.value === AFTER_HOURS_CLOSE_ENTRY ? afterHoursGate.kind !== "open" : !priceKindSupported(route.capabilities, option.value)}
                    title={option.value === AFTER_HOURS_CLOSE_ENTRY ? afterHoursTypeTitle(afterHoursGate) : undefined}
                    onClick={() => setEntryType(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="no-field">
              <div className="no-input-row">
                <div className="no-num-box" data-disabled={isLimit ? undefined : ""} data-flash={flashing ? "" : undefined} data-testid="normal-order-price-box">
                  <span className="no-field-label" aria-hidden="true">가격</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="주문 가격"
                    data-testid="normal-order-price-input"
                    disabled={!isLimit}
                    value={isAfterHours ? (closePrice === null ? "" : formatPrice(closePrice, false)) : isLimit ? (price > 0 ? formatPrice(price, false) : "") : (isMarket ? "시장가" : "최유리")}
                    onChange={(e) => {
                      const next = parsePositiveDigits(e.target.value);
                      setPriceEdited(true);
                      setPrice(next);
                    }}
                    onBlur={() => {
                      if (isLimit && price > 0) setPrice(roundPriceToTick(price, bounds, tickRule));
                    }}
                    onKeyDown={onEntryKeys({ step: stepEntryPrice, enter: focusQuantity })}
                  />
                  {(isLimit || isAfterHours) && <span className="no-unit">원</span>}
                </div>
                <div className="no-steps">
                  <button type="button" className="no-step-btn" aria-label="한 호가 내리기" disabled={!isLimit || !(price > 0)} onClick={() => stepEntryPrice(-1)}>−</button>
                  <button type="button" className="no-step-btn" aria-label="한 호가 올리기" disabled={!isLimit || !(price > 0)} onClick={() => stepEntryPrice(1)}>+</button>
                </div>
              </div>
              <div className="no-under">
                <span className="no-hint num" data-tone={executionHint.tone} data-testid="normal-order-exec-hint">{executionHint.text}</span>
                {afterHoursOpen !== null ? <span className="no-field-meta num">{afterHoursPriceHint(afterHoursOpen.session)}</span> : (
                  <div className="no-chips" role="group" aria-label="호가 바로 입력">
                    {priceChips.map((chip) => (
                      <button
                        key={chip.key}
                        type="button"
                        className="no-chip num"
                        data-testid={`normal-order-price-chip-${chip.key}`}
                        disabled={!isLimit}
                        aria-pressed={pressedChip === chip.key}
                        title={`${chip.label} ${formatPrice(chip.price, false)}원`}
                        onClick={() => { setPriceEdited(true); setPrice(chip.price); }}
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="no-field">
              <div className="no-input-row">
                <div className="no-num-box">
                  <span className="no-field-label" aria-hidden="true">수량</span>
                  <input
                    ref={qtyInputRef}
                    type="text"
                    inputMode="numeric"
                    aria-label="주문 수량"
                    data-private=""
                    data-testid="normal-order-qty-input"
                    value={qtyInput === "" ? "" : Number(qtyInput).toLocaleString("ko-KR")}
                    onChange={(e) => {
                      const next = parsePositiveDigits(e.target.value);
                      setActiveRatio(null);
                      setQtyInput(next > 0 ? String(next) : "");
                    }}
                    onKeyDown={onEntryKeys({ step: (direction) => changeQty(quantity + direction), enter: () => submitRef.current?.focus() })}
                  />
                  <span className="no-unit">주</span>
                </div>
                <div className="no-steps">
                  <button type="button" className="no-step-btn" aria-label="1주 줄이기" onClick={() => changeQty(quantity - 1)}>−</button>
                  <button type="button" className="no-step-btn" aria-label="1주 늘리기" onClick={() => changeQty(quantity + 1)}>+</button>
                </div>
              </div>
              <div className="no-under">
                <span className="no-hint num" data-private="" data-testid="normal-order-qty-max">
                  {side === "sell"
                    ? <><span className="no-hide-w0">매도가능 </span>{(sellable ?? 0).toLocaleString("ko-KR")}주</>
                    : check.maxQuantity !== null && <><span className="no-hide-w0">최대 </span>{check.maxQuantity.toLocaleString("ko-KR")}주</>}
                </span>
              <div className="no-chips" role="group" aria-label={presetMode === "ratio" ? "비율 프리셋" : "금액 프리셋"}>
                {presetMode === "ratio"
                  ? NORMAL_RATIO_PRESETS.map((preset) => {
                      const qty = preset.percent >= 100 ? ratioBase : Math.floor((ratioBase * preset.percent) / 100);
                      return (
                        <button
                          key={preset.percent}
                          type="button"
                          className="no-chip num"
                          data-testid={`normal-order-ratio-${preset.percent}`}
                          disabled={qty <= 0}
                          aria-pressed={activeRatio === preset.percent}
                          title={`${preset.label} · ${qty.toLocaleString("ko-KR")}주`}
                          onClick={() => { setActiveRatio(preset.percent); setQtyInput(String(qty)); }}
                        >
                          {preset.label}
                        </button>
                      );
                    })
                  : settings.amountPresets.map((man) => {
                      const qty = amountForPreset(man, effectivePrice);
                      return (
                        <button
                          key={man}
                          type="button"
                          className="no-chip num"
                          data-testid={`normal-order-amount-${man}`}
                          disabled={qty <= 0}
                          title={`${(man * AMOUNT_UNIT_WON).toLocaleString("ko-KR")}원 기준 약 ${qty.toLocaleString("ko-KR")}주`}
                          onClick={() => changeQty(qty)}
                        >
                          {man.toLocaleString("ko-KR")}만
                        </button>
                      );
                    })}
                <button
                  type="button"
                  className="no-chip no-preset-switch"
                  data-testid="normal-order-preset-switch"
                  title={presetMode === "ratio" ? "금액 단추로 바꾸기" : "비율 단추로 바꾸기"}
                  onClick={() => setPresetMode(presetMode === "ratio" ? "amount" : "ratio")}
                >
                  {presetMode === "ratio" ? "금액으로" : "비율로"}
                </button>
              </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="no-open-panel" data-private="" data-testid="normal-order-open-panel">
            <div className="no-open-head">
              <div className="no-open-filter" role="group" aria-label="미체결 필터">
                <button type="button" aria-pressed={openFilter === "symbol"} onClick={() => setOpenFilter("symbol")}>이 종목</button>
                <button type="button" aria-pressed={openFilter === "all"} onClick={() => setOpenFilter("all")}>전체 계좌</button>
              </div>
              {(symbolOpenGroups.length > 0 || symbolAfterHoursOrders.length > 0) && (
                <button type="button" className="no-txt-btn" data-tone="cancel" disabled={!canOrder} onClick={() => commands.cancelGroups(symbolOpenGroups, symbolAfterHoursOrders)}>이 종목 일괄 취소</button>
              )}
            </div>
            {filteredOpenOrders.length === 0 ? (
              <div className="no-open-empty">미체결 주문이 없습니다</div>
            ) : (
              <ul className="no-open-list">
                {filteredOpenOrders.map((order) => {
                  const editing = editingOrderNo === order.orderNo;
                  const sameSymbol = order.code === code;
                  return (
                    <li key={order.orderNo} className="no-open-item num" data-testid="normal-order-open-row">
                      <div className="no-open-row" title={`주문번호 ${order.orderNo}`}>
                        <span className="no-open-left">
                          <span className="no-open-side" data-side={order.side}>{orderSideLabel(order.side, order.credit)}</span>
                          {openFilter === "all" && <span className="no-open-name">{order.name || order.code}</span>}
                          {order.afterHours !== undefined && <span className="win-tag">{afterHoursName(order.afterHours)}</span>}
                        </span>
                        <span className="no-open-time no-hide-w0">{formatFillTime(order.orderedAt)}</span>
                        <span>
                          {order.openQuantity.toLocaleString("ko-KR")}주 · {sameSymbol && isAmendableOrder(order) ? (
                            <button
                              type="button"
                              className="no-open-price num"
                              data-testid={`normal-order-amend-${order.orderNo}`}
                              aria-label={`${openOrderPriceText(order)} 정정`}
                              aria-expanded={editing}
                              disabled={!canOrder}
                              onClick={() => {
                                setEditingOrderNo(editing ? null : order.orderNo);
                                setEditingPrice(order.price);
                              }}
                            >
                              {openOrderPriceText(order)}
                            </button>
                          ) : openOrderPriceText(order)}
                        </span>
                        <button type="button" className="icon-btn" aria-label="주문 취소" title="주문 취소" data-testid={`normal-order-cancel-${order.orderNo}`} disabled={!canOrder} onClick={() => commands.cancelOne(order.orderNo)}><CloseIcon size={12} /></button>
                      </div>
                      {editing && (
                        <div className="no-inline-amend">
                          <div className="no-num-box" data-flash={flashing ? "" : undefined}>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="정정 가격"
                              data-testid="normal-order-amend-price"
                              value={formatPrice(editingPrice, false)}
                              onChange={(e) => setEditingPrice(parsePositiveDigits(e.target.value))}
                              onBlur={() => setEditingPrice((prev) => (prev > 0 ? roundPriceToTick(prev, bounds, tickRule) : order.price))}
                              onKeyDown={onEntryKeys({ step: stepAmendPrice, enter: () => applyAmend(order) })}
                            />
                            <span className="no-unit">원</span>
                          </div>
                          <div className="no-steps">
                            <button type="button" className="no-step-btn" aria-label="정정가 한 호가 내리기" onClick={() => stepAmendPrice(-1)}>−</button>
                            <button type="button" className="no-step-btn" aria-label="정정가 한 호가 올리기" onClick={() => stepAmendPrice(1)}>+</button>
                          </div>
                          {referencePrice !== null && referencePrice > 0 && (
                            <button type="button" className="no-txt-btn no-hide-w0" onClick={() => setEditingPrice(referencePrice)}>현재가</button>
                          )}
                          <button
                            type="button"
                            className="no-txt-btn"
                            data-tone="primary"
                            data-testid="normal-order-amend-apply"
                            disabled={!(editingPrice > 0) || editingPrice === order.price}
                            onClick={() => applyAmend(order)}
                          >
                            적용
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
        <UnresolvedOrders accountRef={accountRef} />
      </div>
      {tab !== "open" && (
        <div className="no-foot">
          <button
            ref={submitRef}
            type="button"
            className="no-cta"
            data-side={side}
            data-testid="normal-order-submit"
            disabled={ctaDisabled}
            title={afterHoursShut ? ctaText : undefined}
            onKeyDown={ignoreHeldEnter}
            onClick={submitOrder}
          >
            {ctaText}
          </button>
        </div>
      )}
      <OrderStatusBar {...session.statusBar} />
      {commands.confirm && <OrderConfirm request={commands.confirm} onClose={commands.clearConfirm} />}
    </div>
  );
}

function NormalOrderStockWindow({ id, code }: { id: WindowId; code: SymbolCode }) {
  const account = useOrderSessionAccount(id, code);
  return <NormalOrderBody key={code} id={id} code={code} account={account} />;
}

export function NormalOrderWindow({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  if (code === null || isIndexCode(code)) {
    return <StockSymbolGate id={id} code={code} testId="normal-order-symbol-name" />;
  }
  if (ordersRuntime() === null) {
    return (
      <div className="no-win" data-testid="normal-order-window" data-symbol={code}>
        <EmptyState title="연결 안 됨" />
      </div>
    );
  }
  return <NormalOrderStockWindow id={id} code={code} />;
}
