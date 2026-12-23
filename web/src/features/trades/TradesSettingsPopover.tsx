import { useRef, useState, type ReactNode } from "react";
import { DEFAULT_TRADE_HIGHLIGHT, sameTradeHighlight } from "../../layout/windows/tradeHighlight";
import { useTradeHighlight, useTradesMinWon, useUiStore } from "../../stores/ui";
import { CogIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";
import { MinAmountField, type MinAmountFocusRequest } from "./MinAmountField";
import { TradeHighlightField, TradeSettingsPreview } from "./TradeHighlightField";

interface Props {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly focusOnOpen?: MinAmountFocusRequest | null;
  readonly leading?: ReactNode;
}

export function TradesSettingsPopover({ open: controlledOpen, onOpenChange, focusOnOpen = null, leading }: Props) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [resetEpoch, setResetEpoch] = useState(0);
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
        <Popover
          solid
          settings
          anchor={opener}
          focus={focusOnOpen === null}
          releasesClick={(target) => groupRef.current?.contains(target) === true}
          onClose={() => setOpen(false)}
          role="dialog"
          aria-label="체결 설정"
          data-testid="trades-settings"
        >
          <PopoverFrame
            head={{ title: "체결 설정" }}
            footer={isDirty ? (
              <TextButton
                className="ts-reset"
                onClick={() => {
                  setMinWon(0);
                  setHighlight(DEFAULT_TRADE_HIGHLIGHT);
                  setResetEpoch((n) => n + 1);
                }}
              >
                기본값으로
              </TextButton>
            ) : undefined}
          >
            <TradeSettingsPreview minWon={minWon} highlight={highlight} />
            <MinAmountField focusOnOpen={focusOnOpen} resetEpoch={resetEpoch} />
            <TradeHighlightField resetEpoch={resetEpoch} />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
