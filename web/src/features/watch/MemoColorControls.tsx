import type { CSSProperties } from "react";
import type { MemoEffect } from "../../api/generated/MemoEffect";
import type { HexColor } from "../../lib/colors";
import {
  computeEffectPreviewPaint,
  MAX_MEMO_OPACITY,
  MEMO_EFFECTS,
  MEMO_PALETTE,
  memoColorLabel,
  MIN_MEMO_OPACITY,
} from "../../lib/memoStyle";
import { useRecentColors } from "../../persist/recentColors";
import type { ThemeMode } from "../../persist/theme";
import { PopGroup } from "../overlay/PopoverFrame";

interface MemoColorControlsProps {
  readonly color: HexColor | undefined;
  readonly opacity: number;
  readonly effect: MemoEffect;
  readonly mode: ThemeMode;
  readonly onPickColor: (hex: HexColor | undefined) => void;
  readonly onChangeOpacity: (opacity: number) => void;
  readonly onPickEffect: (effect: MemoEffect) => void;
}

export function MemoColorControls({
  color,
  opacity,
  effect,
  mode,
  onPickColor,
  onChangeOpacity,
  onPickEffect,
}: MemoColorControlsProps) {
  const recentColors = useRecentColors();

  return (
    <>
      <PopGroup label="배경색" className="watch-memo-group">
        <div className="watch-memo-palette">
          {MEMO_PALETTE.map((paletteRow) => (
            <div key={paletteRow.label} className="watch-memo-pal-row">
              <span className="watch-memo-pal-label">{paletteRow.label}</span>
              {paletteRow.swatches.map((swatch) => (
                <button
                  key={swatch.hex}
                  type="button"
                  className="watch-memo-sw"
                  data-memo-swatch={swatch.hex}
                  aria-label={swatch.name}
                  title={`${swatch.name} (${swatch.hex})`}
                  aria-pressed={color === swatch.hex}
                  style={{ "--watch-memo-swatch": swatch.hex } as CSSProperties}
                  onClick={() => onPickColor(swatch.hex)}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="watch-memo-sublabel">없음 · 최근</div>
        <div className="watch-memo-recent">
          <button
            type="button"
            className="watch-memo-sw watch-memo-sw-none"
            aria-label="없음"
            title="없음"
            aria-pressed={color === undefined}
            onClick={() => onPickColor(undefined)}
          />
          {recentColors.map((hex) => (
            <button
              key={hex}
              type="button"
              className="watch-memo-sw"
              data-memo-recent={hex}
              aria-label={`최근 ${memoColorLabel(hex) ?? hex}`}
              title={`최근 ${hex}`}
              aria-pressed={color === hex}
              style={{ "--watch-memo-swatch": hex } as CSSProperties}
              onClick={() => onPickColor(hex)}
            />
          ))}
        </div>
        <div className="watch-memo-slider">
          <span>농도</span>
          <input
            type="range"
            min={MIN_MEMO_OPACITY}
            max={MAX_MEMO_OPACITY}
            step={1}
            value={opacity}
            disabled={color === undefined}
            aria-label="농도"
            onChange={(e) => onChangeOpacity(Number(e.target.value))}
          />
          <output>{opacity}%</output>
        </div>
      </PopGroup>
      <PopGroup label="효과" className="watch-memo-group">
        <div className="watch-memo-effects">
          {MEMO_EFFECTS.map((spec) => {
            const preview = computeEffectPreviewPaint(color, opacity, spec.id, mode);
            return (
              <button
                key={spec.id}
                type="button"
                className="watch-memo-fx-btn"
                data-memo-fx-opt={spec.id}
                title={spec.description}
                aria-pressed={effect === spec.id}
                disabled={color === undefined}
                onClick={() => onPickEffect(spec.id)}
              >
                <span className="watch-memo-fx-pv" style={preview.barStyle} aria-hidden="true">
                  {preview.chipDotStyle !== undefined && <span className="watch-memo-fx-pv-chip" style={preview.chipDotStyle} />}
                </span>
                <span>{spec.label}</span>
              </button>
            );
          })}
        </div>
      </PopGroup>
    </>
  );
}
