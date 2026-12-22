import { useWindowHeadSlot, WindowHeadOr } from "../workspace/windowHeadSlot";
import { memo, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { WindowId } from "../../layout/kinds";
import { formatPrice } from "../../lib/format";
import { useStableCallback } from "../../lib/useStableCallback";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { formatQuantity } from "../market-window/format";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { SymbolTags } from "../market-window/SymbolTags";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { ColHead } from "../ui/ColHead";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { keyNewestFirstFills, newestFirst } from "./accountLists";
import { AccountLabel } from "./AccountPicker";
import { formatFillTime, holdingsForFunding, type HoldingView, type ProfitUnit } from "./holdingSummary";
import { HoldingSummary } from "./HoldingSummary";
import { HoldingsPanel } from "./HoldingsPanel";
import { listAnchorRect, listWidthIn, listWindowOf } from "./listPopover";
import type { OrderAccountChoice } from "./orderAccount";
import { SIDE_LABEL } from "../../lib/orderSide";
import { openOrderPriceText, orderSideLabel } from "./orderRules";
import { type GoToSymbol, SymbolName } from "./SymbolName";

export type AccountPanelKind = "open" | "holdings" | "fills";

const TABS: readonly { readonly kind: AccountPanelKind; readonly label: string; readonly shortLabel: string; readonly miniLabel: string }[] = [
  { kind: "open", label: "미체결 주문", shortLabel: "미체결", miniLabel: "미" },
  { kind: "holdings", label: "보유종목", shortLabel: "보유", miniLabel: "보" },
  { kind: "fills", label: "내 체결", shortLabel: "체결", miniLabel: "체" },
];

interface Props {
  readonly windowId: WindowId;
  readonly symbolCode: SymbolCode;
  readonly symbolName: string | null;
  readonly nxtTraded: boolean;
  readonly marginRate?: number;
  readonly choice: OrderAccountChoice;
  readonly onPick: (accountRef: string) => void;
  readonly maskAccount: boolean;
  readonly openOrders: readonly TradingOpenOrder[];
  readonly balance: TradingBalance | null;
  readonly funding?: OrderFunding;
  readonly holding: TradingHolding | null;
  readonly executions: readonly TradingExecution[];
  readonly writable: boolean;
  readonly cancelDisabledTitle?: string;
  readonly mock: boolean;
  readonly onCancel: (orderNo: string) => void;
  readonly panel?: AccountPanelKind | null;
  readonly onPanelChange?: (next: AccountPanelKind | null) => void;
  readonly sellOrdered: number;
  readonly profitUnit: ProfitUnit;
  readonly onProfitUnit: () => void;
  readonly onFillQuantity: (input: string) => void;
  readonly holdingView?: HoldingView;
  readonly funds?: ReactNode;
}

type RowsKind = "open" | "fills";

const HEADS: Readonly<Record<RowsKind, readonly string[]>> = {
  open: ["구분", "종목 · 시각", "수량", "가격", ""],
  fills: ["구분", "종목 · 시각", "수량", "가격"],
};

function RowsHead({ kind }: { kind: RowsKind }) {
  return <ColHead className="od-rows-head" data-kind={kind} aria-hidden="true">{HEADS[kind].map((name, index) => <span key={index}>{name}</span>)}</ColHead>;
}

const quantityOf = (orders: readonly TradingOpenOrder[], side: TradingOpenOrder["side"]): number =>
  orders.reduce((sum, order) => (order.side === side ? sum + order.openQuantity : sum), 0);

function OpenPanel({ orders, writable, cancelDisabledTitle, onCancel, goTo }: { orders: readonly TradingOpenOrder[]; writable: boolean; cancelDisabledTitle?: string; onCancel(orderNo: string): void; goTo: GoToSymbol }) {
  const aside = orders.length === 0 ? undefined : `${orders.length}건 · 매수 ${formatQuantity(quantityOf(orders, "buy"))} · 매도 ${formatQuantity(quantityOf(orders, "sell"))}`;
  return (
    <PopoverFrame head={{ title: "미체결 주문", aside }}>
      {orders.length === 0 ? (
        <p className="od-list-empty">미체결 주문이 없습니다</p>
      ) : (
        <>
          <RowsHead kind="open" />
          <ul className="od-rows" data-kind="open" data-testid="account-open-orders">
            {orders.map((order) => (
              <li key={order.orderNo} data-side={order.side} data-testid="account-open-order">
                <span className="od-side">{orderSideLabel(order.side, order.credit)}</span>
                <span className="od-name-time">
                  <SymbolName code={order.code} name={order.name} goTo={goTo} />
                  <span className="od-time">{formatFillTime(order.orderedAt)}</span>
                </span>
                <span className="od-figure">{formatQuantity(order.openQuantity)}</span>
                <b className="od-figure">{openOrderPriceText(order)}</b>
                <TextButton tone="cancel" className="od-row-cancel" disabled={!writable} title={!writable ? cancelDisabledTitle : undefined} onClick={() => onCancel(order.orderNo)}>취소</TextButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </PopoverFrame>
  );
}

function FillsPanel({
  executions,
  goTo,
}: {
  executions: readonly TradingExecution[];
  goTo: GoToSymbol;
}) {
  const keyedFills = useMemo(() => keyNewestFirstFills(newestFirst(executions)), [executions]);
  return (
    <PopoverFrame head={{ title: "내 체결", aside: keyedFills.length === 0 ? undefined : `오늘 ${keyedFills.length}건` }}>
      {keyedFills.length === 0 ? (
        <p className="od-list-empty">오늘 체결이 없습니다</p>
      ) : (
        <>
          <RowsHead kind="fills" />
          <ul className="od-rows" data-kind="fills" data-testid="account-fills">
            {keyedFills.map(({ item: fill, key: rowKey }) => (
              <li key={rowKey} data-side={fill.side} data-testid="account-fill">
                <span className="od-side">{SIDE_LABEL[fill.side]}</span>
                <span className="od-name-time">
                  <SymbolName code={fill.code} name={fill.name} goTo={goTo} />
                  <span className="od-time">{formatFillTime(fill.time)}</span>
                </span>
                <span className="od-figure">{formatQuantity(fill.quantity)}</span>
                <b className="od-figure">{formatPrice(fill.price, false)}원</b>
              </li>
            ))}
          </ul>
        </>
      )}
    </PopoverFrame>
  );
}

const isTab = (target: Node) => target instanceof Element && target.closest(".od-tab") !== null;
export const AccountBand = memo(function AccountBand({
  windowId,
  symbolCode,
  symbolName,
  nxtTraded,
  marginRate,
  choice,
  onPick,
  maskAccount,
  openOrders,
  balance,
  funding = "cash",
  holding,
  executions,
  writable,
  cancelDisabledTitle,
  mock,
  onCancel,
  panel: controlledPanel,
  onPanelChange,
  sellOrdered,
  profitUnit,
  onProfitUnit,
  onFillQuantity,
  holdingView,
  funds,
}: Props) {
  const titledByHead = useWindowHeadSlot(windowId, "inline") !== null;
  const [localPanel, setLocalPanel] = useState<AccountPanelKind | null>(null);
  const panel = controlledPanel !== undefined ? controlledPanel : localPanel;
  const setPanel = useStableCallback((next: AccountPanelKind | null) => {
    if (onPanelChange) onPanelChange(next);
    else setLocalPanel(next);
  });
  const tabButtons = useRef<Partial<Record<AccountPanelKind, HTMLButtonElement | null>>>({});
  const opener = useRef<HTMLElement | null>(null);
  const [anchorReady, setAnchorReady] = useState(0);
  useLayoutEffect(() => {
    if (panel === null) return;
    const button = tabButtons.current[panel] ?? null;
    if (button !== null && opener.current !== button) {
      opener.current = button;
      setAnchorReady((n) => n + 1);
    }
  }, [panel]);
  const activeHoldings = holdingsForFunding(balance, funding);
  const counts: Record<AccountPanelKind, number> = { open: openOrders.length, holdings: activeHoldings.length, fills: executions.length };
  const activeAnchor = panel === null ? null : (tabButtons.current[panel] ?? opener.current);
  const listWindow = listWindowOf(activeAnchor);
  const label = TABS.find((tab) => tab.kind === panel)?.label;

  const goTo: GoToSymbol = useStableCallback((target) => {
    const layout = useLayoutStore.getState();
    const cellId = useSelectionStore.getState().activeCell;
    const win = layout.layout.windows.find((w) => w.id === windowId);
    layout.pinSymbol(windowId, null);
    if (win && win.link !== null) layout.sendSymbol(windowId, cellId, target);
    else layout.setSymbol(cellId, target);
    setPanel(null);
  });

  const closePanel = useStableCallback(() => {
    setPanel(null);
  });

  const tabs = (
    <div className="od-account-tabs">
      {TABS.map(({ kind, label, shortLabel, miniLabel }) => (
        <TextButton
          key={kind}
          ref={(el) => { tabButtons.current[kind] = el; }}
          className="od-tab"
          data-testid={`account-tab-${kind}`}
          aria-label={`${label} ${counts[kind]}`}
          title={`${label} ${counts[kind]}`}
          expanded={panel === kind}
          onClick={(e) => {
            opener.current = e.currentTarget;
            setPanel(panel === kind ? null : kind);
          }}
        >
          <span className="od-tab-short">{shortLabel}</span>
          <span className="od-tab-mini">{miniLabel}</span>
          {" "}
          <b>{counts[kind]}</b>
        </TextButton>
      ))}
    </div>
  );

  return (
    <div className="od-account" data-testid="order-account" data-mock={mock ? "" : undefined} data-anchor-ready={anchorReady}>
      {titledByHead ? (
        <WindowHeadOr windowId={windowId} slot="inline">
          {mock && <span className="win-tag od-env" data-tone="accent" data-testid="account-mock">모의</span>}
          {funds}
          <AccountLabel choice={choice} maskAccount={maskAccount} onPick={onPick} />
        </WindowHeadOr>
      ) : (
        <WindowToolbar
          className="od-account-bar"
          trailing={(
            <>
              {funds}
              <AccountLabel choice={choice} maskAccount={maskAccount} onPick={onPick} />
            </>
          )}
        >
          <span className="od-head-inline" data-testid="order-symbol-head">
            <InlineSymbolInput windowId={windowId} code={symbolCode} name={symbolName} className="mw-head-name" testId="order-symbol-name" />
            <SymbolTags marginRate={marginRate} nxtTraded={nxtTraded} testIdPrefix="order-symbol" />
          </span>
          {mock && <span className="win-tag od-env" data-tone="accent" data-testid="account-mock">모의</span>}
        </WindowToolbar>
      )}
      <HoldingSummary holding={holding} sellOrdered={sellOrdered} unit={profitUnit} onUnit={onProfitUnit} onFill={onFillQuantity} view={holdingView} trailing={tabs} />
      {panel !== null && activeAnchor !== null && (
        <Popover
          solid
          key={panel}
          anchor={opener}
          anchorRect={() => listAnchorRect(tabButtons.current[panel] ?? opener.current)}
          style={listWindow && { width: listWidthIn(listWindow) }}
          releasesClick={isTab}
          onClose={closePanel}
          role="dialog"
          aria-label={label}
          className="od-list-pop"
          data-testid="account-panel"
          data-panel={panel}
        >
          {panel === "open" && <OpenPanel orders={openOrders} writable={writable} cancelDisabledTitle={cancelDisabledTitle} onCancel={onCancel} goTo={goTo} />}
          {panel === "holdings" && <HoldingsPanel key={funding} balance={balance} funding={funding} symbolCode={symbolCode} activeHolding={holding} goTo={goTo} />}
          {panel === "fills" && <FillsPanel executions={executions} goTo={goTo} />}
        </Popover>
      )}
    </div>
  );
});
