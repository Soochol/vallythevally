import { useEffect, useRef } from "react";
import { DropChoice, DropRow } from "../overlay/SettingsDrop";
import type { SegmentedOption } from "../ui/Segmented";
import { HIGHLIGHT_PRESETS, presetOf, type HighlightPresetKey } from "../../layout/windows/tradeHighlight";
import { endSettingPeek, peekSetting } from "../../stores/settingsPeek";
import { useLastCustomMinWon, useTradesMinWon, useUiStore } from "../../stores/ui";
import { wonCustomValue } from "./wonCustomValue";

type MinChoice = "all" | HighlightPresetKey;

const DEFAULT_CUSTOM_MIN_WON = 30_000_000;

const MIN_OPTIONS: readonly SegmentedOption<MinChoice>[] = [
  { value: "all", label: "전체" },
  ...HIGHLIGHT_PRESETS.map((preset) => ({
    value: preset.key,
    label: preset.shortLabel,
    title: `${preset.label} (${preset.shortLabel} 원)`,
  })),
];

const wonOf = (choice: MinChoice): number => HIGHLIGHT_PRESETS.find((item) => item.key === choice)?.thresholdWon ?? 0;

export interface MinAmountFocusRequest {
  readonly target: "input" | "preset";
  readonly seq: number;
}

export function MinAmountField({ focusOnOpen = null }: { readonly focusOnOpen?: MinAmountFocusRequest | null }) {
  const minWon = useTradesMinWon();
  const lastCustomMinWon = useLastCustomMinWon();
  const setMinWon = useUiStore((s) => s.setTradesMinWon);
  const field = useRef<HTMLDivElement>(null);
  const choice = minWon === 0 ? "all" : presetOf(minWon);

  useEffect(() => {
    if (focusOnOpen?.target === "preset") field.current?.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus();
  }, [focusOnOpen]);

  return (
    <DropRow ref={field} label="보기" data-testid="trade-min-field">
      <DropChoice<MinChoice>
        key={focusOnOpen?.seq}
        label="최소 체결 금액"
        options={MIN_OPTIONS}
        value={choice === "custom" ? null : choice}
        custom={wonCustomValue({
          label: "최소 금액 직접 입력",
          chosenWon: choice === "custom" ? minWon : null,
          initialWon: lastCustomMinWon ?? (minWon > 0 ? minWon : DEFAULT_CUSTOM_MIN_WON),
          editing: focusOnOpen?.target === "input",
          onCommit: setMinWon,
        })}
        onPeek={(next) => (next === null ? endSettingPeek() : peekSetting("tradesMinWon", () => wonOf(next)))}
        onChange={(next) => setMinWon(wonOf(next))}
      />
    </DropRow>
  );
}
