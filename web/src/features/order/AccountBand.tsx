import { useWindowHeadSlot, WindowHeadOr } from "../workspace/windowHeadSlot";
import { memo, type ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { WindowId } from "../../layout/kinds";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { SymbolTags, symbolTagsText } from "../market-window/SymbolTags";
import { WindowToolbar } from "../ui/WindowRows";
import { AccountLabel } from "./AccountPicker";
import type { HoldingView, ProfitUnit } from "./holdingSummary";
import { HoldingSummary } from "./HoldingSummary";
import type { OrderAccountChoice } from "./orderAccount";

interface Props {
  readonly windowId: WindowId;
  readonly symbolCode: SymbolCode;
  readonly symbolInfo: SymbolInfo | null;
  readonly choice: OrderAccountChoice;
  readonly onPick: (accountRef: string) => void;
  readonly maskAccount: boolean;
  readonly quantityNow: number | null;
  readonly holding: TradingHolding | null;
  readonly mock: boolean;
  readonly sellOrdered: number;
  readonly profitUnit: ProfitUnit;
  readonly onProfitUnit: () => void;
  readonly onFillQuantity: (input: string) => void;
  readonly holdingView?: HoldingView;
  readonly funds?: ReactNode;
}

export const AccountBand = memo(function AccountBand({ windowId, symbolCode, symbolInfo, choice, onPick, maskAccount, quantityNow, holding, mock, sellOrdered, profitUnit, onProfitUnit, onFillQuantity, holdingView, funds }: Props) {
  const titledByHead = useWindowHeadSlot(windowId, "inline") !== null;
  const mockTag = mock && <span className="win-tag od-env" data-tone="accent" data-testid="account-mock">모의</span>;
  return (
    <div className="od-account" data-testid="order-account" data-mock={mock ? "" : undefined}>
      {titledByHead ? (
        <WindowHeadOr windowId={windowId} slot="info">{mockTag}</WindowHeadOr>
      ) : (
        <WindowToolbar className="od-account-bar">
          <span className="od-head-inline" data-testid="order-symbol-head">
            <InlineSymbolInput windowId={windowId} code={symbolCode} name={symbolInfo?.name ?? null} hint={symbolInfo === null ? undefined : symbolTagsText(symbolInfo)} className="mw-head-name" testId="order-symbol-name" />
            <SymbolTags symbol={symbolInfo} testIdPrefix="order-symbol" />
          </span>
          {mockTag}
        </WindowToolbar>
      )}
      <HoldingSummary
        labels="tooltip"
        holding={holding}
        quantityNow={quantityNow}
        sellOrdered={sellOrdered}
        unit={profitUnit}
        onUnit={onProfitUnit}
        onFill={onFillQuantity}
        view={holdingView}
        trailing={(
          <span className="od-money">
            {funds}
            <AccountLabel choice={choice} maskAccount={maskAccount} onPick={onPick} />
          </span>
        )}
      />
    </div>
  );
});
