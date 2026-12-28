import { useSyncExternalStore } from "react";
import { isSharedAudioRunning, subscribeAudioRunning } from "../../lib/sound/tonePlayer";
import { endSettingPeek, peekSetting } from "../../stores/settingsPeek";
import { previewTradeSound, primeTradeSound } from "../../stores/tradeSound";
import { useLastCustomHighlightWon, useTradeHighlight, useUiStore } from "../../stores/ui";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropChoice, DropPills, DropRow } from "../overlay/SettingsDrop";
import type { SegmentedOption } from "../ui/Segmented";
import { TextButton } from "../ui/WindowRows";
import { HIGHLIGHT_PRESETS, presetOf, type HighlightPresetKey, type TradeHighlight } from "../../layout/windows/tradeHighlight";
import { wonCustomValue } from "./wonCustomValue";

type HighlightChoice = "off" | HighlightPresetKey;

const TRADE_HIGHLIGHT_LABEL = "큰 체결 강조";
const TRADE_SOUND_LABEL = "큰 체결 소리";

const HIGHLIGHT_OPTIONS: readonly SegmentedOption<HighlightChoice>[] = [
  { value: "off", label: "끔" },
  ...HIGHLIGHT_PRESETS.map((preset) => ({
    value: preset.key,
    label: preset.shortLabel,
    title: `${preset.label} (${preset.shortLabel} 원)`,
  })),
];

export function TradeSoundPreviewButton() {
  const { enabled } = useTradeHighlight();
  return <TextButton disabled={!enabled} onClick={() => previewTradeSound()}>미리 듣기</TextButton>;
}

export function TradeSoundToggle() {
  const highlight = useTradeHighlight();
  const setHighlight = useUiStore((s) => s.setTradeHighlight);
  return (
    <PopToggle
      label={TRADE_SOUND_LABEL}
      checked={highlight.sound}
      disabled={!highlight.enabled}
      onChange={(sound) => {
        if (sound) primeTradeSound();
        setHighlight({ ...highlight, sound });
      }}
    />
  );
}

export function TradeSoundNotice() {
  const highlight = useTradeHighlight();
  const audioRunning = useSyncExternalStore(subscribeAudioRunning, isSharedAudioRunning, () => false);
  if (!highlight.enabled || !highlight.sound || audioRunning) return null;
  return (
    <p className="hl-sound-note" data-testid="hl-sound-blocked">
      화면을 한 번 누르면 소리가 켜집니다
    </p>
  );
}

export function TradeSoundRow() {
  return (
    <DropRow label="소리" name="소리" note={<TradeSoundNotice />}>
      <DropPills>
        <TradeSoundToggle />
        <TradeSoundPreviewButton />
      </DropPills>
    </DropRow>
  );
}

export function TradeHighlightField({ peeks = false }: { readonly peeks?: boolean }) {
  const highlight = useTradeHighlight();
  const lastCustomWon = useLastCustomHighlightWon();
  const setHighlight = useUiStore((s) => s.setTradeHighlight);
  const { enabled, thresholdWon } = highlight;
  const preset = presetOf(thresholdWon);

  const chosen = (choice: HighlightChoice): TradeHighlight => {
    if (choice === "off") return { ...highlight, enabled: false };
    return { ...highlight, enabled: true, thresholdWon: HIGHLIGHT_PRESETS.find((item) => item.key === choice)?.thresholdWon ?? thresholdWon };
  };

  return (
    <DropRow label="강조" data-testid="trade-highlight-field">
      <DropChoice<HighlightChoice>
        label={TRADE_HIGHLIGHT_LABEL}
        options={HIGHLIGHT_OPTIONS}
        value={!enabled ? "off" : preset === "custom" ? null : preset}
        custom={wonCustomValue({
          label: "기준 금액",
          chosenWon: enabled && preset === "custom" ? thresholdWon : null,
          initialWon: lastCustomWon ?? thresholdWon,
          onCommit: (won) => setHighlight({ ...highlight, enabled: true, thresholdWon: won }),
        })}
        onPeek={peeks ? (next) => (next === null ? endSettingPeek() : peekSetting("tradeHighlight", () => chosen(next))) : undefined}
        onChange={(next) => setHighlight(chosen(next))}
      />
    </DropRow>
  );
}
