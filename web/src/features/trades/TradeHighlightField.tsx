import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import "./trades.css";
import { isSharedAudioRunning, subscribeAudioRunning } from "../../lib/sound/tonePlayer";
import { previewTradeSound, primeTradeSound } from "../../stores/tradeSound";
import { useLastCustomHighlightWon, useTradeHighlight, useUiStore } from "../../stores/ui";
import { Segmented, type SegmentOption } from "../market-window/parts";
import { Switch } from "../ui/Switch";
import {
  formatThresholdWon,
  HIGHLIGHT_PRESETS,
  presetOf,
  type HighlightPresetKey,
  type TradeHighlight,
} from "../../layout/windows/tradeHighlight";
import { WonThresholdInput } from "./WonThresholdInput";

type PresetChoice = HighlightPresetKey | "custom";

const PRESET_OPTIONS: readonly SegmentOption<PresetChoice>[] = [
  ...HIGHLIGHT_PRESETS.map((preset) => ({
    value: preset.key as PresetChoice,
    label: preset.shortLabel,
    title: `${preset.label} (${preset.shortLabel} 원)`,
  })),
  { value: "custom", label: "직접" },
];

const ALL_PRESET_CHOICES: readonly PresetChoice[] = PRESET_OPTIONS.map((option) => option.value);

const PREVIEW_ROWS = [
  { time: "10:00:04", price: 70_100, qty: 300, qtyText: "300", side: "buy" as const, dir: "up" as const },
  { time: "10:00:03", price: 70_000, qty: 100, qtyText: "100", side: "none" as const, dir: undefined },
  { time: "10:00:02", price: 70_100, qty: 2_200, qtyText: "2,200", side: "buy" as const, dir: "up" as const },
  { time: "10:00:01", price: 70_000, qty: 500, qtyText: "500", side: "sell" as const, dir: "down" as const },
] as const;

function TradeSettingsPreview({ minWon, highlight }: { readonly minWon: number; readonly highlight: TradeHighlight }) {
  const rows = PREVIEW_ROWS.map((row) => {
    const won = row.price * row.qty;
    const filtered = minWon > 0 && won < minWon;
    const highlighted = !filtered && highlight.enabled && won >= highlight.thresholdWon;
    return { ...row, filtered, highlighted };
  });
  const anyFiltered = rows.some((row) => row.filtered);

  return (
    <>
      <div className="ts-prev" aria-hidden="true">
        {rows.map((row) => (
          <div
            key={row.time}
            className={row.filtered ? "ts-prev-r is-off" : "ts-prev-r"}
            data-hl={row.highlighted ? "" : undefined}
            data-side={row.highlighted ? row.side : undefined}
          >
            <span>{row.time}</span>
            <span data-dir={row.dir}>{row.price.toLocaleString("ko-KR")}</span>
            <span className="ts-prev-qty" data-dir={row.highlighted ? row.side === "buy" ? "up" : "down" : undefined}>{row.qtyText}</span>
          </div>
        ))}
      </div>
      <p className="ts-cap">
        미리보기: {anyFiltered ? "흐린 줄은 걸러져 안 보임" : "걸러진 체결 없음"}
        {highlight.enabled ? " · 진한 줄은 강조" : ""}
      </p>
    </>
  );
}

interface Props {
  readonly standalone?: boolean;
  readonly minWon?: number;
  readonly resetEpoch?: number;
}

export function TradeHighlightField({ standalone = false, minWon = 0, resetEpoch = 0 }: Props) {
  const highlight = useTradeHighlight();
  const lastCustomWon = useLastCustomHighlightWon();
  const setHighlight = useUiStore((s) => s.setTradeHighlight);
  const audioRunning = useSyncExternalStore(subscribeAudioRunning, isSharedAudioRunning, () => false);
  const [customMode, setCustomMode] = useState(() => presetOf(highlight.thresholdWon) === "custom");
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef(false);

  useEffect(() => {
    if (resetEpoch > 0) setCustomMode(false);
  }, [resetEpoch]);

  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    inputRef.current?.focus();
    inputRef.current?.select();
  });

  const currentPreset: PresetChoice = customMode ? "custom" : presetOf(highlight.thresholdWon);
  const showBlockedNotice = highlight.enabled && highlight.sound && !audioRunning;

  const applyPreset = (choice: PresetChoice) => {
    if (choice === "custom") {
      setCustomMode(true);
      if (lastCustomWon !== null && lastCustomWon !== highlight.thresholdWon) {
        setHighlight({ ...highlight, thresholdWon: lastCustomWon });
      }
      pendingFocus.current = true;
      return;
    }
    const preset = HIGHLIGHT_PRESETS.find((item) => item.key === choice);
    if (!preset) return;
    setCustomMode(false);
    setHighlight({ ...highlight, thresholdWon: preset.thresholdWon });
  };

  return (
    <div className={standalone ? "ts-grp" : "ts-grp hl-field-section"} data-testid="trade-highlight-field">
      <h5>
        강조 <small>10호가·호가주문·체결창</small>
      </h5>
      <div className="ts-fr">
        <span className="ts-lbl">큰 체결</span>
        <div className="ts-ctrl">
          <Switch
            size="sm"
            checked={highlight.enabled}
            ariaLabel="큰 체결 강조"
            label={<span className="ts-sw-state">{highlight.enabled ? "켬" : "끔"}</span>}
            className="ts-sw"
            onChange={(enabled) => setHighlight({ ...highlight, enabled })}
          />
        </div>

        <span className="ts-lbl">기준</span>
        <div className="ts-ctrl">
          <Segmented<PresetChoice>
            label="체결 하이라이트 프리셋"
            options={PRESET_OPTIONS}
            value={currentPreset}
            disabled={highlight.enabled ? undefined : ALL_PRESET_CHOICES}
            className="ts-seg"
            onChange={applyPreset}
          />
          {currentPreset === "custom" && (
            <WonThresholdInput
              value={highlight.thresholdWon}
              label="기준 금액"
              disabled={!highlight.enabled}
              inputRef={inputRef}
              onCommit={(thresholdWon) => setHighlight({ ...highlight, thresholdWon })}
            />
          )}
        </div>

        <span className="ts-lbl">소리</span>
        <div className="ts-ctrl">
          <div className="ts-sound-row">
            <Switch
              size="sm"
              checked={highlight.sound}
              disabled={!highlight.enabled}
              ariaLabel="큰 체결 소리"
              label={<span className="ts-sw-state">{highlight.sound ? "켬" : "끔"}</span>}
              className="ts-sw"
              onChange={(sound) => {
                if (sound) primeTradeSound();
                setHighlight({ ...highlight, sound });
              }}
            />
            <button
              type="button"
              className="ts-link"
              disabled={!highlight.enabled}
              onClick={() => previewTradeSound()}
            >
              미리 듣기
            </button>
          </div>
          {showBlockedNotice && (
            <p className="hl-sound-note" data-testid="hl-sound-blocked">
              화면을 한 번 누르면 소리가 켜집니다
            </p>
          )}
        </div>
      </div>

      {standalone ? (
        <TradeSettingsPreview minWon={minWon} highlight={highlight} />
      ) : (
        highlight.enabled && (
          <div className="hl-preview" aria-hidden="true">
            <div className="hl-preview-row" data-hl="" data-side="buy">
              <span>강조</span>
              <span className="hl-preview-qty">{formatThresholdWon(highlight.thresholdWon)}↑</span>
            </div>
          </div>
        )
      )}
    </div>
  );
}
