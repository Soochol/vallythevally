import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { isSharedAudioRunning, subscribeAudioRunning } from "../../lib/sound/tonePlayer";
import { parseWonInput } from "../../lib/won";
import { previewTradeSound, primeTradeSound } from "../../stores/tradeSound";
import { useLastCustomHighlightWon, useTradeHighlight, useUiStore } from "../../stores/ui";
import { Segmented, type SegmentOption } from "../market-window/parts";
import {
  formatThresholdWon,
  HIGHLIGHT_PRESETS,
  isValidThresholdWon,
  presetOf,
  type HighlightPresetKey,
} from "../../layout/windows/tradeHighlight";

type PresetChoice = HighlightPresetKey | "custom";
type SoundChoice = "off" | "on";

const PRESET_OPTIONS: readonly SegmentOption<PresetChoice>[] = [
  ...HIGHLIGHT_PRESETS.map((preset) => ({ value: preset.key as PresetChoice, label: preset.label })),
  { value: "custom", label: "직접" },
];

const ALL_PRESET_CHOICES: readonly PresetChoice[] = PRESET_OPTIONS.map((option) => option.value);

const SOUND_OPTIONS: readonly SegmentOption<SoundChoice>[] = [
  { value: "off", label: "끄기" },
  { value: "on", label: "켜기" },
];

const ALL_SOUND_CHOICES: readonly SoundChoice[] = SOUND_OPTIONS.map((option) => option.value);

interface Props {
  readonly standalone?: boolean;
}

export function TradeHighlightField({ standalone = false }: Props) {
  const highlight = useTradeHighlight();
  const lastCustomWon = useLastCustomHighlightWon();
  const setHighlight = useUiStore((s) => s.setTradeHighlight);
  const audioRunning = useSyncExternalStore(subscribeAudioRunning, isSharedAudioRunning, () => false);
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [customMode, setCustomMode] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingSelect = useRef(false);

  useLayoutEffect(() => {
    if (!pendingSelect.current) return;
    pendingSelect.current = false;
    inputRef.current?.select();
  });

  const clearEdits = () => {
    setDraft(null);
    setInvalid(false);
  };

  const applyPreset = (choice: PresetChoice) => {
    clearEdits();
    if (choice === "custom") {
      setCustomMode(true);
      if (lastCustomWon !== null && lastCustomWon !== highlight.thresholdWon) {
        setHighlight({ ...highlight, thresholdWon: lastCustomWon });
      }
      pendingSelect.current = true;
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    const preset = HIGHLIGHT_PRESETS.find((item) => item.key === choice);
    if (!preset) return;
    setCustomMode(false);
    setHighlight({ ...highlight, thresholdWon: preset.thresholdWon });
  };

  const editThreshold = (raw: string) => {
    setDraft(raw);
    const parsed = parseWonInput(raw, { clampMin: false });
    if (parsed !== null && isValidThresholdWon(parsed)) {
      setInvalid(false);
      setHighlight({ ...highlight, thresholdWon: parsed });
      return;
    }
    setInvalid(true);
  };

  const blurThreshold = () => {
    if (invalid) return;
    setDraft(null);
  };

  const currentPreset: PresetChoice = customMode ? "custom" : presetOf(highlight.thresholdWon);
  const showBlockedNotice = highlight.enabled && highlight.sound && !audioRunning;

  return (
    <div className={standalone ? "hl-field" : "hl-field hl-field-section"} data-testid="trade-highlight-field">
      <p className="od-settings-head">10호가·호가주문·체결창에 적용</p>
      <label className="od-settings-flag">
        <input
          type="checkbox"
          checked={highlight.enabled}
          onChange={(event) => {
            clearEdits();
            setHighlight({ ...highlight, enabled: event.target.checked });
          }}
        />
        체결 하이라이트
      </label>
      <fieldset disabled={!highlight.enabled}>
        <legend>프리셋</legend>
        <Segmented<PresetChoice>
          label="체결 하이라이트 프리셋"
          options={PRESET_OPTIONS}
          value={currentPreset}
          disabled={highlight.enabled ? undefined : ALL_PRESET_CHOICES}
          className="hl-preset-seg"
          onChange={applyPreset}
        />
      </fieldset>
      <fieldset disabled={!highlight.enabled}>
        <legend>기준 금액</legend>
        <div className="hl-threshold-row">
          <input
            ref={inputRef}
            type="text"
            inputMode="text"
            aria-label="기준 금액"
            aria-invalid={invalid ? "true" : undefined}
            disabled={!highlight.enabled}
            value={draft ?? formatThresholdWon(highlight.thresholdWon)}
            onChange={(event) => editThreshold(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !invalid) event.currentTarget.blur();
            }}
            onBlur={blurThreshold}
          />
        </div>
      </fieldset>
      {highlight.enabled && (
        <div className="hl-preview" aria-hidden="true">
          <div className="hl-preview-row" data-hl="" data-side="buy">
            <span>강조</span>
            <span className="hl-preview-qty">{formatThresholdWon(highlight.thresholdWon)}↑</span>
          </div>
        </div>
      )}
      <fieldset disabled={!highlight.enabled}>
        <div className="hl-sound-head">
          <legend>체결 소리</legend>
          <button
            type="button"
            className="hl-preview-btn"
            disabled={!highlight.enabled}
            onClick={() => {
              previewTradeSound();
            }}
          >
            미리 듣기
          </button>
        </div>
        <Segmented<SoundChoice>
          label="체결 소리"
          options={SOUND_OPTIONS}
          value={highlight.sound ? "on" : "off"}
          disabled={highlight.enabled ? undefined : ALL_SOUND_CHOICES}
          className="hl-sound-seg"
          onChange={(choice) => {
            const next = choice === "on";
            if (next) primeTradeSound();
            setHighlight({ ...highlight, sound: next });
          }}
        />
        {showBlockedNotice && (
          <p className="hl-sound-note" data-testid="hl-sound-blocked">
            화면을 한 번 누르면 소리가 켜집니다
          </p>
        )}
      </fieldset>
    </div>
  );
}
