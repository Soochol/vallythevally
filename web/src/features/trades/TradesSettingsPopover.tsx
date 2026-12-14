import { useRef, useState, type ReactNode } from "react";
import { DEFAULT_TRADE_HIGHLIGHT, sameTradeHighlight } from "../../layout/windows/tradeHighlight";
import { useTradeHighlight, useTradesMinWon, useUiStore } from "../../stores/ui";
import { CogIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { MinAmountField, type MinAmountFocusRequest } from "./MinAmountField";
import { TradeHighlightField } from "./TradeHighlightField";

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
      <button
        type="button"
        ref={opener}
        className="od-gear bk-gear tr-gear"
        data-testid="trades-settings-button"
        aria-label="체결 설정"
        aria-expanded={open}
        title="체결 설정"
        onClick={() => setOpen(!open)}
      >
        <CogIcon size={14} />
      </button>
      {open && (
        <Popover
          solid
          anchor={opener}
          focus={focusOnOpen === null}
          releasesClick={(target) => groupRef.current?.contains(target) === true}
          onClose={() => setOpen(false)}
          role="dialog"
          aria-label="체결 설정"
          className="od-settings-pop ts-pop"
          data-testid="trades-settings"
        >
          <MinAmountField focusOnOpen={focusOnOpen} resetEpoch={resetEpoch} />
          <TradeHighlightField standalone minWon={minWon} resetEpoch={resetEpoch} />
          <div className="ts-foot">
            <span className="ts-cap">바꾸면 바로 적용</span>
            {isDirty && (
              <button
                type="button"
                className="ts-link"
                onClick={() => {
                  setMinWon(0);
                  setHighlight(DEFAULT_TRADE_HIGHLIGHT);
                  setResetEpoch((n) => n + 1);
                }}
              >
                기본값으로
              </button>
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}
