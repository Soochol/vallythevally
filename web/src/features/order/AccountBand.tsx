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
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { SymbolTags } from "../market-window/SymbolTags";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { keyNewestFirstFills, newestFirst } from "./accountLists";
import { AccountLabel } from "./AccountPicker";
import { holdingsForFunding, type HoldingView, type ProfitUnit } from "./holdingSummary";
import { HoldingSummary } from "./HoldingSummary";
import { HoldingsPanel } from "./HoldingsPanel";
import { ACCOUNT_LIST_MAX_WIDTH, isCompactList, listAnchorRect, listWidthIn, listWindowOf } from "./listPopover";
import type { OrderAccountChoice } from "./orderAccount";
import { SIDE_LABEL } from "../../lib/orderSide";
import { openOrderPriceText, orderSideLabel } from "./orderRules";
import type { GoToSymbol } from "./SymbolName";
import { TradeRow, TradeSummary } from "./TradeList";
import { executionAmount, openOrderAmount, tradeTotals } from "./tradeTotals";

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

interface TradePanelProps {
  readonly symbolCode: SymbolCode;
  readonly compact: boolean;
  readonly goTo: GoToSymbol;
}

const plainPrice = (price: number): string => (price > 0 ? formatPrice(price, false) : "-");

function OpenPanel({ orders, writable, cancelDisabledTitle, onCancel, symbolCode, compact, goTo }: TradePanelProps & { readonly orders: readonly TradingOpenOrder[]; readonly writable: boolean; readonly cancelDisabledTitle?: string; onCancel(orderNo: string): void }) {
  return (
    <PopoverFrame head={{ title: "미체결 주문", aside: orders.length === 0 ? undefined : `${orders.length}건` }}>
      {orders.length === 0 ? (
        <p className="od-list-empty">미체결 주문이 없습니다</p>
      ) : (
        <>
          <TradeSummary totals={tradeTotals(orders, openOrderAmount)} />
          <ul className="od-trades" data-kind="open" data-testid="account-open-orders">
            {orders.map((order) => (
              <TradeRow
                key={order.orderNo}
                testId="account-open-order"
                code={order.code}
                name={order.name}
                side={order.side}
                sideText={orderSideLabel(order.side, order.credit)}
                time={order.orderedAt}
                quantity={order.openQuantity}
                orderedQuantity={order.quantity}
                priceText={openOrderPriceText(order, plainPrice)}
                amount={openOrderAmount(order)}
                current={order.code === symbolCode}
                compact={compact}
                goTo={goTo}
                action={<TextButton tone="cancel" className="od-row-cancel" disabled={!writable} title={!writable ? cancelDisabledTitle : undefined} onClick={() => onCancel(order.orderNo)}>취소</TextButton>}
              />
            ))}
          </ul>
        </>
      )}
    </PopoverFrame>
  );
}

function FillsPanel({ executions, symbolCode, compact, goTo }: TradePanelProps & { readonly executions: readonly TradingExecution[] }) {
  const keyedFills = useMemo(() => keyNewestFirstFills(newestFirst(executions)), [executions]);
  return (
    <PopoverFrame head={{ title: "내 체결", aside: keyedFills.length === 0 ? undefined : `오늘 ${keyedFills.length}건` }}>
      {keyedFills.length === 0 ? (
        <p className="od-list-empty">오늘 체결이 없습니다</p>
      ) : (
        <>
          <TradeSummary totals={tradeTotals(executions, executionAmount)} />
          <ul className="od-trades" data-kind="fills" data-testid="account-fills">
            {keyedFills.map(({ item: fill, key }) => (
              <TradeRow
                key={key}
                testId="account-fill"
                code={fill.code}
                name={fill.name}
                side={fill.side}
                sideText={SIDE_LABEL[fill.side]}
                time={fill.time}
                quantity={fill.quantity}
                priceText={plainPrice(fill.price)}
                amount={executionAmount(fill)}
                current={fill.code === symbolCode}
                compact={compact}
                goTo={goTo}
              />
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
  const listWidth = listWindow && listWidthIn(listWindow, ACCOUNT_LIST_MAX_WIDTH);
  const compact = listWidth !== undefined && isCompactList(listWidth);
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
          <b data-private="">{counts[kind]}</b>
        </TextButton>
      ))}
    </div>
  );

  return (
    <div className="od-account" data-testid="order-account" data-mock={mock ? "" : undefined} data-anchor-ready={anchorReady}>
      {titledByHead ? (
        <WindowHeadOr windowId={windowId} slot="info">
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
          anchorRect={() => listAnchorRect(tabButtons.current[panel] ?? opener.current, ACCOUNT_LIST_MAX_WIDTH)}
          style={listWidth === undefined ? undefined : { width: listWidth }}
          releasesClick={isTab}
          onClose={closePanel}
          role="dialog"
          aria-label={label}
          className="od-list-pop"
          data-testid="account-panel"
          data-panel={panel}
          data-compact={compact ? "" : undefined}
        >
          {panel === "open" && <OpenPanel orders={openOrders} writable={writable} cancelDisabledTitle={cancelDisabledTitle} onCancel={onCancel} symbolCode={symbolCode} compact={compact} goTo={goTo} />}
          {panel === "holdings" && <HoldingsPanel key={funding} balance={balance} funding={funding} symbolCode={symbolCode} activeHolding={holding} compact={compact} goTo={goTo} />}
          {panel === "fills" && <FillsPanel executions={executions} symbolCode={symbolCode} compact={compact} goTo={goTo} />}
        </Popover>
      )}
    </div>
  );
});
