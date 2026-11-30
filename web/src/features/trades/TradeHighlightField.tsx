import { useRef, useState } from "react";
import { parseWonInput } from "../../lib/won";
import { useTradeHighlight, useUiStore } from "../../stores/ui";
import { Segmented, type SegmentOption } from "../market-window/parts";
import {
  formatTierWon,
  HIGHLIGHT_PRESETS,
  isValidTiersWon,
  MAX_TIERS,
  nextTierWon,
  presetOf,
  type HighlightPresetKey,
} from "./highlight";

type PresetChoice = HighlightPresetKey | "custom";

const PRESET_OPTIONS: readonly SegmentOption<PresetChoice>[] = [
  ...HIGHLIGHT_PRESETS.map((preset) => ({ value: preset.key as PresetChoice, label: preset.label })),
  { value: "custom", label: "직접" },
];

const ALL_PRESET_CHOICES: readonly PresetChoice[] = PRESET_OPTIONS.map((option) => option.value);

interface Props {
  readonly standalone?: boolean;
}

export function TradeHighlightField({ standalone = false }: Props) {
  const highlight = useTradeHighlight();
  const setHighlight = useUiStore((s) => s.setTradeHighlight);
  const [drafts, setDrafts] = useState<Readonly<Record<number, string>>>({});
  const [invalidMap, setInvalidMap] = useState<Readonly<Record<number, boolean>>>({});
  const firstInput = useRef<HTMLInputElement>(null);

  const clearEdits = () => {
    setDrafts({});
    setInvalidMap({});
  };

  const applyPreset = (choice: PresetChoice) => {
    if (choice === "custom") {
      firstInput.current?.focus();
      return;
    }
    const preset = HIGHLIGHT_PRESETS.find((item) => item.key === choice);
    if (!preset) return;
    clearEdits();
    setHighlight({ ...highlight, tiersWon: preset.tiersWon });
  };

  const addTier = () => {
    if (highlight.tiersWon.length >= MAX_TIERS) return;
    clearEdits();
    setHighlight({ ...highlight, tiersWon: [...highlight.tiersWon, nextTierWon(highlight.tiersWon)] });
  };

  const removeTier = () => {
    if (highlight.tiersWon.length <= 1) return;
    clearEdits();
    setHighlight({ ...highlight, tiersWon: highlight.tiersWon.slice(0, -1) });
  };

  const editTier = (index: number, raw: string) => {
    setDrafts((prev) => ({ ...prev, [index]: raw }));
    const parsed = parseWonInput(raw, { clampMin: false });
    const candidate = parsed === null ? null : highlight.tiersWon.map((won, at) => (at === index ? parsed : won));
    if (candidate !== null && isValidTiersWon(candidate)) {
      setInvalidMap((prev) => {
        if (!prev[index]) return prev;
        const next = { ...prev };
        delete next[index];
        return next;
      });
      setHighlight({ ...highlight, tiersWon: candidate });
      return;
    }
    setInvalidMap((prev) => ({ ...prev, [index]: true }));
  };

  const blurTier = (index: number) => {
    if (invalidMap[index]) return;
    setDrafts((prev) => {
      if (!(index in prev)) return prev;
      const next = { ...prev };
      delete next[index];
      return next;
    });
  };

  const currentPreset = presetOf(highlight.tiersWon);
  const canAdd = highlight.enabled && highlight.tiersWon.length < MAX_TIERS;
  const canRemove = highlight.enabled && highlight.tiersWon.length > 1;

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
        <div className="hl-tiers-head">
          <legend>단계 기준</legend>
          <div className="hl-tiers-step">
            <button
              type="button"
              className="hl-step-btn"
              aria-label="단계 줄이기"
              disabled={!canRemove}
              onClick={removeTier}
            >
              −
            </button>
            <button
              type="button"
              className="hl-step-btn"
              aria-label="단계 추가"
              disabled={!canAdd}
              onClick={addTier}
            >
              +
            </button>
          </div>
        </div>
        <div className="hl-tiers-list">
          {highlight.tiersWon.map((won, index) => {
            const invalid = invalidMap[index] === true;
            return (
              <label key={index} className="hl-tier-row">
                <span className="hl-tier-label">{index + 1}단</span>
                <input
                  ref={index === 0 ? firstInput : undefined}
                  type="text"
                  inputMode="text"
                  aria-label={`${index + 1}단 기준 금액`}
                  aria-invalid={invalid ? "true" : undefined}
                  disabled={!highlight.enabled}
                  value={drafts[index] ?? formatTierWon(won)}
                  onChange={(event) => editTier(index, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !invalid) event.currentTarget.blur();
                  }}
                  onBlur={() => blurTier(index)}
                />
              </label>
            );
          })}
        </div>
      </fieldset>
      {highlight.enabled && (
        <div className="hl-preview" aria-hidden="true">
          {highlight.tiersWon.map((won, index) => (
            <div key={index} className="hl-preview-row" data-hl={index + 1} data-side="buy">
              <span>{index + 1}단</span>
              <span className="hl-preview-qty">{formatTierWon(won)}↑</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
