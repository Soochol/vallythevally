import { useEffect, useRef, useState, type RefObject } from "react";
import { Segmented, type SegmentOption } from "../market-window/parts";
import { HIGHLIGHT_PRESETS, presetOf, type HighlightPresetKey } from "../../layout/windows/tradeHighlight";
import { useLastCustomMinWon, useTradesMinWon, useUiStore } from "../../stores/ui";
import { WonThresholdInput } from "./WonThresholdInput";

type MinChoice = "all" | HighlightPresetKey | "custom";

const DEFAULT_CUSTOM_MIN_WON = 30_000_000;

const MIN_OPTIONS: readonly SegmentOption<MinChoice>[] = [
  { value: "all", label: "전체" },
  ...HIGHLIGHT_PRESETS.map((preset) => ({
    value: preset.key as MinChoice,
    label: preset.shortLabel,
    title: `${preset.label} (${preset.shortLabel} 원)`,
  })),
  { value: "custom", label: "직접" },
];

function choiceOf(won: number, customMode: boolean): MinChoice {
  if (customMode) return "custom";
  if (won === 0) return "all";
  return presetOf(won);
}

export interface MinAmountFocusRequest {
  readonly target: "input" | "preset";
  readonly seq: number;
}

interface Props {
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly focusOnOpen?: MinAmountFocusRequest | null;
  readonly resetEpoch?: number;
}

export function MinAmountField({ inputRef, focusOnOpen = null, resetEpoch = 0 }: Props) {
  const minWon = useTradesMinWon();
  const lastCustomMinWon = useLastCustomMinWon();
  const setMinWon = useUiStore((s) => s.setTradesMinWon);
  const [customMode, setCustomMode] = useState(() => minWon > 0 && presetOf(minWon) === "custom");
  const localInputRef = useRef<HTMLInputElement>(null);
  const resolvedInputRef = inputRef ?? localInputRef;
  const fieldRef = useRef<HTMLDivElement>(null);
  const pendingInputFocus = useRef(false);
  const handledFocusSeq = useRef(0);

  useEffect(() => {
    if (resetEpoch > 0) setCustomMode(false);
  }, [resetEpoch]);

  useEffect(() => {
    if (minWon === 0) setCustomMode(false);
  }, [minWon]);

  useEffect(() => {
    if (focusOnOpen !== null && handledFocusSeq.current !== focusOnOpen.seq) {
      handledFocusSeq.current = focusOnOpen.seq;
      pendingInputFocus.current = false;
      if (focusOnOpen.target === "input") {
        resolvedInputRef.current?.focus();
        resolvedInputRef.current?.select();
      } else {
        fieldRef.current?.querySelector<HTMLButtonElement>('.ts-seg button[aria-pressed="true"]')?.focus();
      }
      return;
    }
    if (pendingInputFocus.current) {
      pendingInputFocus.current = false;
      resolvedInputRef.current?.focus();
      resolvedInputRef.current?.select();
    }
  });

  const currentChoice = choiceOf(minWon, customMode);
  const showInput = currentChoice === "custom";

  const onSelect = (choice: MinChoice) => {
    if (choice === "custom") {
      setCustomMode(true);
      const next = lastCustomMinWon ?? (minWon > 0 ? minWon : DEFAULT_CUSTOM_MIN_WON);
      if (next !== minWon) setMinWon(next);
      pendingInputFocus.current = true;
      return;
    }
    setCustomMode(false);
    if (choice === "all") {
      setMinWon(0);
      return;
    }
    const preset = HIGHLIGHT_PRESETS.find((item) => item.key === choice);
    if (preset) setMinWon(preset.thresholdWon);
  };

  return (
    <div ref={fieldRef} className="ts-grp" data-testid="trade-min-field">
      <h5>
        걸러 보기 <small>모든 체결창</small>
      </h5>
      <div className="ts-fr">
        <span className="ts-lbl">최소 금액</span>
        <div className="ts-ctrl">
          <Segmented<MinChoice>
            label="최소 체결 금액"
            options={MIN_OPTIONS}
            value={currentChoice}
            className="ts-seg"
            onChange={onSelect}
          />
          {showInput && (
            <WonThresholdInput
              value={minWon > 0 ? minWon : DEFAULT_CUSTOM_MIN_WON}
              label="최소 금액 직접 입력"
              inputRef={resolvedInputRef}
              onCommit={setMinWon}
            />
          )}
        </div>
      </div>
    </div>
  );
}
