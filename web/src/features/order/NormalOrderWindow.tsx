import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { orderEntryKey } from "../../layout/windows/orderEntries";
import { AMOUNT_UNIT_WON } from "../../layout/windows/orderSettings";
import { formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { stepPrice, tickSize } from "../../lib/tick";
import { useStableCallback } from "../../lib/useStableCallback";
import { priceKindSupported, supportedRoutes } from "../../orders/order/orderCapabilities";
import { ordersRuntime } from "../../orders/start";
import { useLayoutStore } from "../../stores/layout";
import { matchesPricePick, usePricePickStore } from "../../stores/pricePick";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import { useBookReplayOrderLockPlaying } from "../book-replay/useBookReplay";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { MarginRateTag } from "../market-window/MarginRateTag";
import { StockSymbolGate, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useInfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { EmptyState } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";
import { AccountLabel } from "./AccountPicker";
import { formatFillTime, type ProfitUnit, toggledUnit } from "./holdingSummary";
import { BuyableChip, HoldingSummary } from "./HoldingSummary";
import { amountForPreset, buildLimitStripModel, buildPriceChips, describeExecutionHint, NORMAL_RATIO_PRESETS, type NormalPresetMode, parsePositiveDigits, quantityForWon, roundPriceToTick } from "./normalOrderRules";
import { AFTER_HOURS_CLOSE_ENTRY, checkOrder, fillPrice, type OrderBlock, type OrderEntryType, type OrderQuotes } from "./orderCheck";
import { setOrderFunding } from "./orderApi";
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
  const { replayLocked, liveQuotes, bounds, tickRule, symbolInfo } = market;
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
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPickSeq = useRef<number>(usePricePickStore.getState().lastPick?.seq ?? 0);

  const ask1 = liveQuotes?.asks[0]?.price ?? null;
  const bid1 = liveQuotes?.bids[0]?.price ?? null;
  const quantity = typedQuantity(qtyInput);
  const session = useOrderSession(account, { id, code, market, entry: { quantity } });
  const { choice, route, access, funding, data, holding, sellOrdered, canOrder, commands, accountRef, accountText, referencePrice, nxtNotTraded, exitReplay } = session;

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
  const upperLimit = bounds.upper;
  const quotes = useMemo<OrderQuotes>(() => ({ ask1, bid1, upperLimit, referencePrice }), [ask1, bid1, upperLimit, referencePrice]);
  const enteredPrice = isAfterHours ? closePrice : isLimit ? price : null;
  const effectivePrice = fillPrice(side, entryType, enteredPrice, quotes);
  const estimatedWon = effectivePrice > 0 && quantity > 0 ? effectivePrice * quantity : 0;
  const checkNxtNotTraded = isAfterHours ? false : nxtNotTraded;
  const check = useMemo(
    () => checkOrder({ side, orderType: entryType, price: enteredPrice, quantity }, { buying: data.capacity.buying, sellable, nxtNotTraded: checkNxtNotTraded, quotes }),
    [side, entryType, enteredPrice, quantity, data.capacity.buying, sellable, checkNxtNotTraded, quotes],
  );
  const limitModel = useMemo(
    () => buildLimitStripModel({ check, side, funding, holdingQuantity: holding?.quantity ?? 0 }),
    [check, side, funding, holding?.quantity],
  );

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

  const summaryId = useId();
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

  const applyLimitFix = () => {
    const fix = limitModel.fix;
    if (fix === null) return;
    if (fix.kind === "route_sor") {
      setSettings({ ...settings, venue: "combined" });
    } else if (fix.kind === "funding_cash") {
      setOrderFunding("cash", accountRef);
      session.say({ tone: "info", text: "주문 구분을 현금으로 전환했습니다", fades: true });
    } else if (fix.kind === "funding_cash_margin") {
      setOrderFunding("cash_margin", accountRef);
      session.say({ tone: "info", text: "주문 구분을 현금+미수로 전환했습니다", fades: true });
    } else {
      changeQty(fix.quantity);
    }
  };

  const submitOrder = () => {
    if (entryType !== AFTER_HOURS_CLOSE_ENTRY) {
      commands.placeTyped({ side, orderType: entryType, price: enteredPrice, quantity }, quotes);
      return;
    }
    const now = afterHoursGateNow(route.capabilities);
    if (now.kind === "open") commands.placeAfterHours(side, { session: now.session, closePrice: closePriceOf(now.session, { previousClose: market.feed.previousClose, krxClose: market.krxClose }), fillsFrom: now.fillsFrom });
  };

  const ratioBase = check.maxQuantity ?? 0;

  const filteredOpenOrders = useMemo(
    () => (openFilter === "symbol" ? data.openOrders.filter((o) => o.code === code) : data.openOrders),
    [data.openOrders, openFilter, code],
  );
  const symbolOpenGroups = useMemo(
    () => [...data.groups.values()].filter((g) => g.orders.length > 0),
    [data.groups],
  );
  const symbolAfterHoursOrders = useMemo(
    () => [...data.afterHoursGroups.values()].flatMap((g) => g.orders),
    [data.afterHoursGroups],
  );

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
      <div className="no-account-bar">
        <span className="no-head-inline">
          <InlineSymbolInput windowId={id} code={code} name={symbolInfo?.name ?? null} className="mw-head-name" testId="normal-order-symbol-name" />
          {symbolInfo?.nxtEnabled === true && <span className="win-tag mw-head-nxt">NXT</span>}
          <MarginRateTag rate={symbolInfo?.marginRate} testId="normal-order-symbol-margin" />
          {route.mock && <span className="win-tag od-env" data-tone="accent">모의투자</span>}
        </span>
        <span className="no-trailing">
          <AccountLabel choice={choice} maskAccount={settings.maskAccount} onPick={session.pickAccount} />
          <OrderSettingsPopover settings={settings} venue={route.venue} routes={supportedRoutes(route.capabilities)} mock={route.mock} nxtNotTraded={nxtNotTraded} holding={holding !== null} onChange={setSettings} />
        </span>
      </div>
      <div className="no-summary-row">
        <HoldingSummary id={summaryId} holding={holding} sellOrdered={sellOrdered} unit={profitUnit} onUnit={toggleProfitUnit} onFill={fillSellQuantity} />
        <BuyableChip account={accountRef} accountText={accountText} balance={data.balance} orderable={data.orderable} funding={funding} credit={data.credit} buyableProblem={data.buyableProblem} />
      </div>
      {replayLocked && <ReplayLockRow playing={replayPlaying} onExit={exitReplay} />}
      <div className="no-tabs" role="tablist" aria-label="일반주문 탭">
        <button type="button" role="tab" className="no-tab" data-tab="buy" data-testid="normal-order-tab-buy" aria-selected={tab === "buy"} onClick={() => setTab("buy")}>매수</button>
        <button type="button" role="tab" className="no-tab" data-tab="sell" data-testid="normal-order-tab-sell" aria-selected={tab === "sell"} onClick={() => setTab("sell")}>매도</button>
        <button type="button" role="tab" className="no-tab" data-tab="open" data-testid="normal-order-tab-open" aria-selected={tab === "open"} onClick={() => setTab("open")}>
          미체결 <span className="no-tab-count num" data-testid="normal-order-open-count">{data.openOrders.length}</span>
        </button>
      </div>

      <div className="no-body">
        {tab !== "open" ? (
          <div className="no-form">
            <div className="no-field">
              <div className="no-field-top">
                <span className="no-field-label">주문 유형</span>
                <span className="no-field-meta num" data-tone={executionHint.tone} data-testid="normal-order-exec-hint">{executionHint.text}</span>
              </div>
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
              <div className="no-field-top">
                <span className="no-field-label">{side === "buy" ? "매수 가격" : "매도 가격"}</span>
                <span className="no-field-meta num">{afterHoursOpen !== null ? afterHoursPriceHint(afterHoursOpen.session) : isLimit && price > 0 ? `호가단위 ${tickSize(price, tickRule).toLocaleString("ko-KR")}원` : "거래소 체결가 적용"}</span>
              </div>
              <div className="no-input-row">
                <div className="no-num-box" data-disabled={isLimit ? undefined : ""} data-flash={flashing ? "" : undefined} data-testid="normal-order-price-box">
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
                  />
                  {(isLimit || isAfterHours) && <span className="no-unit">원</span>}
                </div>
                <div className="no-steps">
                  <button type="button" className="no-step-btn" aria-label="한 호가 내리기" disabled={!isLimit || !(price > 0)} onClick={() => { setPriceEdited(true); setPrice(Math.max(bounds.lower ?? 1, stepPrice(price, -1, tickRule))); }}>−</button>
                  <button type="button" className="no-step-btn" aria-label="한 호가 올리기" disabled={!isLimit || !(price > 0)} onClick={() => { setPriceEdited(true); setPrice(Math.min(bounds.upper ?? Number.MAX_SAFE_INTEGER, stepPrice(price, 1, tickRule))); }}>+</button>
                </div>
              </div>
              <div className="no-chips" role="group" aria-label="호가 바로 입력">
                {priceChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    className="no-chip num"
                    data-testid={`normal-order-price-chip-${chip.key}`}
                    disabled={!isLimit}
                    aria-pressed={isLimit && price === chip.price}
                    title={`${chip.label} ${formatPrice(chip.price, false)}원`}
                    onClick={() => { setPriceEdited(true); setPrice(chip.price); }}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="no-field">
              <div className="no-field-top">
                <span className="no-field-label">수량</span>
                <div className="no-preset-seg" role="group" aria-label="프리셋 기준">
                  <button type="button" aria-pressed={presetMode === "ratio"} onClick={() => setPresetMode("ratio")}>비율</button>
                  <button type="button" aria-pressed={presetMode === "amount"} onClick={() => setPresetMode("amount")}>금액</button>
                </div>
              </div>
              <div className="no-input-row">
                <div className="no-num-box">
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="주문 수량"
                    data-testid="normal-order-qty-input"
                    value={qtyInput === "" ? "" : Number(qtyInput).toLocaleString("ko-KR")}
                    onChange={(e) => {
                      const next = parsePositiveDigits(e.target.value);
                      setActiveRatio(null);
                      setQtyInput(next > 0 ? String(next) : "");
                    }}
                  />
                  <span className="no-unit">주</span>
                </div>
                <div className="no-steps">
                  <button type="button" className="no-step-btn" aria-label="1주 줄이기" onClick={() => changeQty(quantity - 1)}>−</button>
                  <button type="button" className="no-step-btn" aria-label="1주 늘리기" onClick={() => changeQty(quantity + 1)}>+</button>
                </div>
              </div>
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
              </div>
            </div>

            <div className="no-field">
              <div className="no-field-top">
                <span className="no-field-label">{isMarket ? "예상 주문 금액" : "총 주문 금액"}</span>
                <span className="no-field-meta num">{side === "buy" ? (check.maxQuantity !== null ? `최대 ${check.maxQuantity.toLocaleString("ko-KR")}주` : "") : `매도가능 ${(sellable ?? 0).toLocaleString("ko-KR")}주`}</span>
              </div>
              <div className="no-num-box" data-disabled={isMarket ? "" : undefined} data-tone={limitModel.dangerText !== null && side === "buy" ? "danger" : undefined}>
                {isMarket && <span className="no-prefix">예상</span>}
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="총 주문 금액"
                  data-testid="normal-order-amount-input"
                  disabled={isMarket}
                  value={estimatedWon > 0 ? estimatedWon.toLocaleString("ko-KR") : ""}
                  onChange={(e) => {
                    const won = parsePositiveDigits(e.target.value);
                    changeQty(quantityForWon(won, effectivePrice));
                  }}
                />
                <span className="no-unit">원</span>
              </div>
            </div>

            <div className="no-limit-strip num" data-testid="normal-order-limit-strip">
              <div className="no-gauge">
                {limitModel.cashPct > 0 && <div className="no-gauge-seg" data-kind={limitModel.sellMode ? "sell" : "cash"} style={{ width: `${limitModel.cashPct}%` }} />}
                {limitModel.marginPct > 0 && <div className="no-gauge-seg" data-kind="margin" style={{ width: `${limitModel.marginPct}%` }} />}
                {limitModel.overPct > 0 && <div className="no-gauge-seg" data-kind="over" style={{ width: `${limitModel.overPct}%` }} />}
              </div>
              <div className="no-limit-row">
                {limitModel.dangerText !== null ? (
                  <>
                    <span className="no-limit-left" data-danger="" title={limitModel.dangerTitle ?? undefined} data-testid="normal-order-limit-danger">{limitModel.dangerText}</span>
                    {limitModel.fixLabel !== null && (
                      <button type="button" className="no-limit-fix" data-testid="normal-order-limit-fix" onClick={applyLimitFix}>{limitModel.fixLabel}</button>
                    )}
                  </>
                ) : (
                  <>
                    <span className="no-limit-left">{limitModel.leftLabel} <b>{limitModel.leftValue}</b></span>
                    <span className="no-limit-right">{limitModel.rightLabel} <b>{limitModel.rightValue}</b></span>
                  </>
                )}
              </div>
            </div>

            <button
              type="button"
              className="no-cta"
              data-side={side}
              data-testid="normal-order-submit"
              disabled={ctaDisabled}
              title={afterHoursShut ? ctaText : undefined}
              onClick={submitOrder}
            >
              {ctaText}
            </button>
          </div>
        ) : (
          <div className="no-open-panel" data-testid="normal-order-open-panel">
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
                      <div className="no-open-row">
                        <span className="no-open-left">
                          <span className="no-open-side" data-side={order.side}>{orderSideLabel(order.side, order.credit)}</span>
                          <span className="no-open-name">{order.name || order.code}</span>
                          {order.afterHours !== undefined && <span className="win-tag">{afterHoursName(order.afterHours)}</span>}
                          <span className="no-open-time no-hide-w0">{formatFillTime(order.orderedAt)}</span>
                        </span>
                        <span>{order.openQuantity.toLocaleString("ko-KR")}주 · {openOrderPriceText(order)}</span>
                      </div>
                      <div className="no-open-row">
                        <span className="no-open-time">{order.orderNo}</span>
                        <span className="no-open-actions">
                          {sameSymbol && isAmendableOrder(order) && (
                            <button
                              type="button"
                              className="no-txt-btn"
                              data-testid={`normal-order-amend-${order.orderNo}`}
                              disabled={!canOrder}
                              onClick={() => {
                                if (editing) {
                                  setEditingOrderNo(null);
                                } else {
                                  setEditingOrderNo(order.orderNo);
                                  setEditingPrice(order.price);
                                }
                              }}
                            >
                              {editing ? "닫기" : "정정"}
                            </button>
                          )}
                          <button type="button" className="no-txt-btn" data-tone="cancel" data-testid={`normal-order-cancel-${order.orderNo}`} disabled={!canOrder} onClick={() => commands.cancelOne(order.orderNo)}>취소</button>
                        </span>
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
                            />
                            <span className="no-unit">원</span>
                          </div>
                          <div className="no-steps">
                            <button type="button" className="no-step-btn" aria-label="정정가 한 호가 내리기" onClick={() => setEditingPrice((prev) => Math.max(bounds.lower ?? 1, stepPrice(prev, -1, tickRule)))}>−</button>
                            <button type="button" className="no-step-btn" aria-label="정정가 한 호가 올리기" onClick={() => setEditingPrice((prev) => Math.min(bounds.upper ?? Number.MAX_SAFE_INTEGER, stepPrice(prev, 1, tickRule)))}>+</button>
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
                            onClick={() => {
                              commands.modifyOrders(order.side, order.price, [order], editingPrice);
                              setEditingOrderNo(null);
                            }}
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
