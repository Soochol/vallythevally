import { useRef, useState, type ReactNode } from "react";
import { DEFAULT_TRADE_HIGHLIGHT, sameTradeHighlight } from "../../layout/windows/tradeHighlight";
import { useTradeHighlight, useTradesMinWon, useUiStore } from "../../stores/ui";
import { CogIcon } from "../../ui/icons";
import { SettingsDrop } from "../overlay/SettingsDrop";
import { TextButton } from "../ui/WindowRows";
import { MinAmountField, type MinAmountFocusRequest } from "./MinAmountField";
import { TradeHighlightField, TradeSoundRow } from "./TradeHighlightField";

interface Props {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly focusOnOpen?: MinAmountFocusRequest | null;
  readonly leading?: ReactNode;
}

export function TradesSettingsPopover({ open: controlledOpen, onOpenChange, focusOnOpen = null, leading }: Props) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const opener = useRef<HTMLButtonElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const minWon = useTradesMinWon();
  const highlight = useTradeHighlight();
  const setMinWon = useUiStore((s) => s.setTradesMinWon);
  const setHighlight = useUiStore((s) => s.setTradeHighlight);
  const isDirty = minWon !== 0 || !sameTradeHighlight(highlight, DEFAULT_TRADE_HIGHLIGHT);

  return (
    <div ref={groupRef} className="tr-settings">
      {leading}
      <TextButton
        ref={opener}
        data-testid="trades-settings-button"
        aria-label="체결 설정"
        expanded={open}
        title="체결 설정"
        onClick={() => setOpen(!open)}
      >
        <CogIcon size={14} />
      </TextButton>
      {open && (
        <SettingsDrop
          anchor={opener}
          label="체결 설정"
          testId="trades-settings"
          size="small"
          focus={focusOnOpen === null}
          releasesClick={(target) => groupRef.current?.contains(target) === true}
          onClose={() => setOpen(false)}
          footer={isDirty ? (
            <TextButton
              onClick={() => {
                setMinWon(0);
                setHighlight(DEFAULT_TRADE_HIGHLIGHT);
              }}
            >
              기본값으로
            </TextButton>
          ) : undefined}
        >
          <MinAmountField focusOnOpen={focusOnOpen} />
          <TradeHighlightField peeks />
          <TradeSoundRow />
        </SettingsDrop>
      )}
    </div>
  );
}
