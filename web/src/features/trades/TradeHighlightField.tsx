import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import "./trades.css";
import { isSharedAudioRunning, subscribeAudioRunning } from "../../lib/sound/tonePlayer";
import { previewTradeSound, primeTradeSound } from "../../stores/tradeSound";
import { useLastCustomHighlightWon, useTradeHighlight, useUiStore } from "../../stores/ui";
import { Segmented, type SegmentOption } from "../market-window/parts";
import { PopGroup, PopRow, PopSwitchRow } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";
import {
  formatThresholdWon,
  HIGHLIGHT_PRESETS,
  presetOf,
  type HighlightPresetKey,
  type TradeHighlight,
} from "../../layout/windows/tradeHighlight";
import { WonThresholdInput } from "./WonThresholdInput";

type PresetChoice = HighlightPresetKey | "custom";

const TRADE_HIGHLIGHT_GROUP_LABEL = "강조 · 10호가·호가주문·체결창";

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
  { time: "10:00:04", price: 70_100, qty: 300, qtyText: "300", side: "buy" as const },
  { time: "10:00:03", price: 70_000, qty: 100, qtyText: "100", side: "none" as const },
  { time: "10:00:02", price: 70_100, qty: 2_200, qtyText: "2,200", side: "buy" as const },
  { time: "10:00:01", price: 70_000, qty: 500, qtyText: "500", side: "sell" as const },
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
      <div className="win-card ts-prev" aria-hidden="true">
        {rows.map((row) => (
          <div
            key={row.time}
            className={row.filtered ? "ts-prev-r is-off" : "ts-prev-r"}
            data-hl={row.highlighted ? "" : undefined}
            data-side={row.highlighted ? row.side : undefined}
          >
            <span>{row.time}</span>
            <span>{row.price.toLocaleString("ko-KR")}</span>
            <span className="ts-prev-qty" data-dir={row.side === "buy" ? "up" : row.side === "sell" ? "down" : undefined}>{row.qtyText}</span>
          </div>
        ))}
      </div>
      <p className="ts-cap">
        미리보기: {anyFiltered ? "흐린 줄은 걸러져 안 보임" : "걸러진 체결 없음"}
        {highlight.enabled ? " · 굵은 체결량은 강조" : ""}
      </p>
    </>
  );
}

interface Props {
  readonly standalone?: boolean;
  readonly minWon?: number;
  readonly resetEpoch?: number;
  readonly groupLabel?: string;
}

export function TradeHighlightField({ standalone = false, minWon = 0, resetEpoch = 0, groupLabel = TRADE_HIGHLIGHT_GROUP_LABEL }: Props) {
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
    <PopGroup label={groupLabel} data-testid="trade-highlight-field">
      <PopSwitchRow
        label={standalone ? "큰 체결" : "큰 체결 강조"}
        ariaLabel="큰 체결 강조"
        checked={highlight.enabled}
        onChange={(enabled) => setHighlight({ ...highlight, enabled })}
      />
      <PopRow label="기준">
        <Segmented<PresetChoice>
          label="체결 하이라이트 프리셋"
          options={PRESET_OPTIONS}
          value={currentPreset}
          disabled={highlight.enabled ? undefined : ALL_PRESET_CHOICES}
          onChange={applyPreset}
        />
      </PopRow>
      {currentPreset === "custom" && (
        <div className="pop-row-extra">
          <WonThresholdInput
            value={highlight.thresholdWon}
            label="기준 금액"
            disabled={!highlight.enabled}
            inputRef={inputRef}
            onCommit={(thresholdWon) => setHighlight({ ...highlight, thresholdWon })}
          />
        </div>
      )}
      <PopSwitchRow
        label={standalone ? "소리" : "큰 체결 소리"}
        ariaLabel="큰 체결 소리"
        checked={highlight.sound}
        disabled={!highlight.enabled}
        beforeSwitch={(
          <TextButton disabled={!highlight.enabled} onClick={() => previewTradeSound()}>
            미리 듣기
          </TextButton>
        )}
        onChange={(sound) => {
          if (sound) primeTradeSound();
          setHighlight({ ...highlight, sound });
        }}
      />
      {showBlockedNotice && (
        <p className="hl-sound-note" data-testid="hl-sound-blocked">
          화면을 한 번 누르면 소리가 켜집니다
        </p>
      )}
      {standalone ? (
        <TradeSettingsPreview minWon={minWon} highlight={highlight} />
      ) : (
        highlight.enabled && (
          <PopRow label="미리보기" className="hl-preview" aria-hidden="true">
            <span className="hl-preview-chip" data-hl="" data-side="buy">{formatThresholdWon(highlight.thresholdWon)}↑</span>
          </PopRow>
        )
      )}
    </PopGroup>
  );
}
