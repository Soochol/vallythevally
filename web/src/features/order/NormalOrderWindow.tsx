import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderType } from "../../api/generated/OrderType";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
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
import { exitOrderLock, isOrderLockedNow, useBookReplayOrderLockPlaying } from "../book-replay/useBookReplay";
import { useShownRejection } from "../market-window/feedStatus";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { MarginRateTag } from "../market-window/MarginRateTag";
import { StockSymbolGate, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useInfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { EmptyState } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";
import { AccountLabel } from "./AccountPicker";
import { atLivePrice, formatFillTime, holdingOf, holdingsForFunding, type ProfitUnit, remainingToSell, sellOrderQuantity, toggledUnit } from "./holdingSummary";
import { BuyableChip, HoldingSummary } from "./HoldingSummary";
import { amountForPreset, buildLimitStripModel, buildPriceChips, describeExecutionHint, NORMAL_RATIO_PRESETS, type NormalPresetMode, parsePositiveDigits, quantityForWon, roundPriceToTick } from "./normalOrderRules";
import { FALLBACK_NOTICE, namedAccountText, type OrderAccountChoice } from "./orderAccount";
import { setOrderFunding } from "./orderApi";
import { OrderConfirm } from "./OrderConfirm";
import { OrderLockBand } from "./OrderLockBand";
import { orderSideLabel, typedQuantity } from "./orderRules";
import { OrderSettingsPopover } from "./OrderSettingsPopover";
import { OrderStatusBar } from "./OrderStatusBar";
import { ReplayLockRow } from "./ReplayLockRow";
import { REPLAY_LOCKED_TEXT } from "./statusText";
import { UnresolvedOrders, useEngineHold, useEngineRoute } from "./UnresolvedOrders";
import { type AccountBalanceState, useAccountBalance } from "./useAccountBalance";
import { useNewOrderBlock } from "./useNewOrderBlock";
import { usePickableOrderAccount } from "./useOrderAccount";
import { useOrderCommands } from "./useOrderCommands";
import { type OrderAccess, useOrderAccess, useOrderData, useOrderFunding } from "./useOrderData";
import { type OrderRoute, useOrderRoute } from "./useOrderRoute";
import { type OrderWrites, useOrderWrites } from "./useOrderWrites";
import "./normalOrder.css";

type MainTab = "buy" | "sell" | "open";
type OpenFilter = "symbol" | "all";

const DEFAULT_ORDER_QUANTITY = 10;
const PRICE_FLASH_MS = 280;

const ORDER_TYPES: readonly { readonly value: OrderType; readonly label: string }[] = [
  { value: "limit", label: "지정가" },
  { value: "market", label: "시장가" },
  { value: "best_limit", label: "최유리" },
];

function NormalOrderBody({
  id,
  code,
  choice,
  onPickAccount,
  route,
  access,
  funding,
  balance,
  writes,
}: {
  id: WindowId;
  code: SymbolCode;
  choice: OrderAccountChoice;
  onPickAccount: (accountRef: string) => void;
  route: OrderRoute;
  access: OrderAccess;
  funding: OrderFunding;
  balance: AccountBalanceState;
  writes: OrderWrites;
}) {
  const settings = useOrderSettings();
  const setSettings = useUiStore((s) => s.setOrderSettings);
  const rememberEntry = useUiStore((s) => s.rememberOrderEntry);
  const windowLink = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const infoPager = useInfoPager();
  const market = useLadderMarket(code, infoPager, settings.skipSpreadGap, id, { pollWhileCut: access.open });
  const { feed, replay, replayLocked, liveQuotes, bounds, tickRule, symbolInfo } = market;
  const replayPlaying = useBookReplayOrderLockPlaying(code, id);
  const exitReplay = useStableCallback(() => exitOrderLock(code, id));
  const accountRef = choice.current?.ref ?? null;
  const nxtNotTraded = route.venue === "nxt" && symbolInfo?.nxtEnabled === false;

  const entryKey = useLayoutStore((s) => orderEntryKey(s.layout.id, id, code));
  const [kept] = useState(() => {
    const { prefs } = useUiStore.getState();
    return prefs.orderSettings.keepLastEntry ? prefs.orderEntries[entryKey] ?? null : null;
  });

  const [tab, setTab] = useState<MainTab>("buy");
  const [orderType, setOrderType] = useState<OrderType>("limit");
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
  const referencePrice = feed.lastPrice ?? feed.previousClose ?? bid1 ?? ask1;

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
    if (!matchesPricePick(lastPick, windowLink, code)) return;
    if (tab === "open" && editingOrderNo !== null) {
      setEditingPrice(lastPick.price);
      triggerFlash();
      return;
    }
    setOrderType("limit");
    setPrice(lastPick.price);
    setPriceEdited(true);
    triggerFlash();
  }, [lastPick, windowLink, code, tab, editingOrderNo, triggerFlash]);

  const data = useOrderData(accountRef, code, access.open, referencePrice, balance, route.capabilities.credit, funding);
  const fellBack = choice.fallback !== "none";
  useEffect(() => {
    if (fellBack) writes.say({ tone: "info", text: FALLBACK_NOTICE, fades: true });
  }, [fellBack]);
  const forgetSaved = choice.fallback === "forgetSaved";
  useEffect(() => {
    if (!forgetSaved) return;
    const { prefs } = useUiStore.getState();
    setSettings({ ...prefs.orderSettings, account: null });
  }, [forgetSaved]);
  const routeNotice = route.notice;
  useEffect(() => {
    if (routeNotice !== null) writes.say({ tone: "info", text: routeNotice, fades: true });
  }, [routeNotice]);
  useEffect(() => {
    if (!replayLocked && writes.status?.text === REPLAY_LOCKED_TEXT) writes.dismiss();
  }, [replayLocked, writes.status?.text, writes.dismiss]);

  const activeHoldings = holdingsForFunding(data.balance, funding);
  const holding = useMemo(() => atLivePrice(holdingOf(activeHoldings, code), feed.lastPrice), [activeHoldings, code, feed.lastPrice]);
  const engineChecks = useEngineRoute(accountRef);
  const writable = access.open && (engineChecks || (!data.blocked && writes.status?.unknown !== true));
  const engineHold = useEngineHold(accountRef);
  const canOrder = writable && !replayLocked;
  const newOrderBlock = useNewOrderBlock(id, code, !feed.receiving);
  const quantity = typedQuantity(qtyInput);
  const clearBuyRatio = useCallback(() => {}, []);

  const commands = useOrderCommands(
    {
      code,
      symbolInfo,
      currentAccount: choice.current,
      accountText: namedAccountText(choice),
      orderVenue: route.venue,
      capabilities: route.capabilities,
      funding,
      mock: route.mock,
      nxtNotTraded,
      replayLocked,
      newOrderBlock,
      quantity,
      buyRatio: null,
      keepLastEntry: settings.keepLastEntry,
      capacity: data.capacity,
      groups: data.groups,
      openOrdersListedAt: data.openOrdersListedAt,
      openOrders: data.openOrders,
      confirmOrders: settings.confirmOrders,
    },
    writes,
    (nextQuantity, usedAt) => rememberEntry(entryKey, { quantity: nextQuantity, usedAt }),
    clearBuyRatio,
    exitReplay,
    () => isOrderLockedNow(code, id),
  );

  const sellOrdered = sellOrderQuantity(data.groups, data.pending, code, data.openOrdersListedAt, funding === "credit");
  const sellableRemaining = holding === null ? 0 : Math.max(0, remainingToSell(holding, sellOrdered));
  const side: OrderSide = tab === "sell" ? "sell" : "buy";
  const isLimit = orderType === "limit";
  const isMarket = orderType === "market";
  const effectivePrice = isLimit ? price : (side === "sell" ? (bid1 ?? referencePrice ?? 0) : (ask1 ?? referencePrice ?? 0));
  const evalPrice = isMarket && side === "buy" ? (bounds.upper ?? effectivePrice) : effectivePrice;
  const estimatedWon = effectivePrice > 0 && quantity > 0 ? effectivePrice * quantity : 0;
  const requiredAmount = evalPrice > 0 && quantity > 0 ? evalPrice * quantity : 0;

  const limitModel = useMemo(
    () =>
      buildLimitStripModel({
        side,
        funding,
        nxtNotTraded,
        requiredAmount,
        evalPrice,
        quantity,
        buying: data.capacity.buying,
        holdingQuantity: holding?.quantity ?? 0,
        sellableQuantity: sellableRemaining,
      }),
    [side, funding, nxtNotTraded, requiredAmount, evalPrice, quantity, data.capacity.buying, holding?.quantity, sellableRemaining],
  );

  const executionHint = useMemo(
    () => describeExecutionHint({ side, orderType, price, lastPrice: referencePrice, ask1, bid1 }),
    [side, orderType, price, referencePrice, ask1, bid1],
  );

  const priceChips = useMemo(
    () => buildPriceChips({ side, ask1, bid1, lastPrice: referencePrice, holdingAvg: holding?.averagePrice ?? null }),
    [side, ask1, bid1, referencePrice, holding?.averagePrice],
  );

  const summaryId = useId();
  const accountText = namedAccountText(choice);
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
    if (limitModel.fixKind === "route_sor") {
      setSettings({ ...settings, venue: "combined" });
    } else if (limitModel.fixKind === "funding_cash") {
      setOrderFunding("cash", accountRef);
      writes.say({ tone: "info", text: "주문 구분을 현금으로 전환했습니다", fades: true });
    } else if (limitModel.fixKind === "funding_cash_margin") {
      setOrderFunding("cash_margin", accountRef);
      writes.say({ tone: "info", text: "주문 구분을 현금+미수로 전환했습니다", fades: true });
    } else if (limitModel.fixKind === "fit_max_buy" || limitModel.fixKind === "fit_max_sell") {
      if (limitModel.fixQuantity !== null) changeQty(limitModel.fixQuantity);
    }
  };

  const submitOrder = () => {
    commands.placeTyped(side, orderType, isLimit ? price : null, quantity, referencePrice, bounds.upper);
  };

  const ratioBase = side === "sell"
    ? sellableRemaining
    : (evalPrice > 0 && data.capacity.buying !== null ? Math.floor(data.capacity.buying.amount / evalPrice) : 0);

  const filteredOpenOrders = useMemo(
    () => (openFilter === "symbol" ? data.openOrders.filter((o) => o.code === code) : data.openOrders),
    [data.openOrders, openFilter, code],
  );
  const symbolOpenGroups = useMemo(
    () => [...data.groups.values()].filter((g) => g.orders.length > 0),
    [data.groups],
  );

  const rejection = useShownRejection(feed.rejected, market.feedClosed);
  const sideLabel = orderSideLabel(side, funding === "credit");
  const ctaDisabled = !canOrder || limitModel.blocked || quantity <= 0 || (isLimit && !(price > 0));
  const ctaText = limitModel.blocked && limitModel.blockedReason
    ? limitModel.blockedReason
    : quantity <= 0
      ? "수량을 입력하세요"
      : isLimit
        ? `${sideLabel} ${quantity.toLocaleString("ko-KR")}주 · ${estimatedWon.toLocaleString("ko-KR")}원`
        : `${sideLabel} ${quantity.toLocaleString("ko-KR")}주 · ${orderType === "market" ? "시장가" : "최유리"}`;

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
          <AccountLabel choice={choice} maskAccount={settings.maskAccount} onPick={onPickAccount} />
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
              <div className="no-seg" role="group" aria-label="주문 유형">
                {ORDER_TYPES.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="no-seg-btn"
                    data-testid={`normal-order-type-${option.value}`}
                    aria-pressed={orderType === option.value}
                    disabled={!priceKindSupported(route.capabilities, option.value)}
                    onClick={() => setOrderType(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="no-field">
              <div className="no-field-top">
                <span className="no-field-label">{side === "buy" ? "매수 가격" : "매도 가격"}</span>
                <span className="no-field-meta num">{isLimit && price > 0 ? `호가단위 ${tickSize(price, tickRule).toLocaleString("ko-KR")}원` : "거래소 체결가 적용"}</span>
              </div>
              <div className="no-input-row">
                <div className="no-num-box" data-disabled={isLimit ? undefined : ""} data-flash={flashing ? "" : undefined} data-testid="normal-order-price-box">
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="주문 가격"
                    data-testid="normal-order-price-input"
                    disabled={!isLimit}
                    value={isLimit ? (price > 0 ? formatPrice(price, false) : "") : (isMarket ? "시장가" : "최유리")}
                    onChange={(e) => {
                      const next = parsePositiveDigits(e.target.value);
                      setPriceEdited(true);
                      setPrice(next);
                    }}
                    onBlur={() => {
                      if (isLimit && price > 0) setPrice(roundPriceToTick(price, bounds, tickRule));
                    }}
                  />
                  {isLimit && <span className="no-unit">원</span>}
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
                <span className="no-field-meta num">{side === "buy" ? (evalPrice > 0 && data.capacity.buying !== null ? `최대 ${Math.floor(data.capacity.buying.amount / evalPrice).toLocaleString("ko-KR")}주` : "") : `매도가능 ${sellableRemaining.toLocaleString("ko-KR")}주`}</span>
              </div>
              <div className="no-num-box" data-disabled={isMarket ? "" : undefined} data-tone={limitModel.blocked && side === "buy" ? "danger" : undefined}>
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
              {symbolOpenGroups.length > 0 && (
                <button type="button" className="no-txt-btn" data-tone="cancel" disabled={!canOrder} onClick={() => commands.cancelGroups(symbolOpenGroups)}>이 종목 일괄 취소</button>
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
                          <span className="no-open-time no-hide-w0">{formatFillTime(order.orderedAt)}</span>
                        </span>
                        <span>{order.openQuantity.toLocaleString("ko-KR")}주 · {formatPrice(order.price, false)}원</span>
                      </div>
                      <div className="no-open-row">
                        <span className="no-open-time">{order.orderNo}</span>
                        <span className="no-open-actions">
                          {sameSymbol && (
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
      <OrderStatusBar status={writes.status} queued={writes.queued} blocked={engineChecks ? engineHold : data.blocked} engineChecks={engineChecks} dataProblem={data.problem} rejection={rejection} replay={market.replayEnabled ? replay : null} closingNote={market.closingNote} onUndo={commands.cancelOne} onReconcile={writes.reconcile} onDismiss={writes.dismiss} />
      {commands.confirm && <OrderConfirm request={commands.confirm} onClose={commands.clearConfirm} />}
    </div>
  );
}

function NormalOrderStockWindow({ id, code }: { id: WindowId; code: SymbolCode }) {
  const { choice, pick: pickAccount } = usePickableOrderAccount();
  const route = useOrderRoute(choice);
  const access = useOrderAccess(choice);
  const funding = useOrderFunding(choice.current?.ref ?? null);
  const balance = useAccountBalance(choice.current?.ref ?? null, access.open, funding);
  const symbolName = useSymbolInfo(code).data?.name ?? null;
  const writes = useOrderWrites(
    choice.current,
    code,
    route.venue,
    id,
    {
      isBlocked: () => isOrderLockedNow(code, id),
      onBlocked: () => ({ tone: "error", text: REPLAY_LOCKED_TEXT }),
    },
    symbolName,
  );
  return (
    <NormalOrderBody
      key={code}
      id={id}
      code={code}
      choice={choice}
      onPickAccount={pickAccount}
      route={route}
      access={access}
      funding={funding}
      balance={balance}
      writes={writes}
    />
  );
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
