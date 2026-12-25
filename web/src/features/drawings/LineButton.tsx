import { type ReactNode, useRef, useState } from "react";
import { drawingColor } from "../../chart/drawings/DrawingLayer";
import type { Dash, Width } from "../../chart/drawings/types";
import { besideStyleBar } from "./styleBarSpot";
import { fromDrawingPaletteToken, toDrawingPaletteToken } from "../../lib/colors";
import { useThemeMode } from "../../persist/useThemeMode";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { ColorGrid } from "../color/ColorGrid";
import { ColorDialog } from "../color/ColorPicker";
import { resolveColorHex } from "../color/resolveColor";
import { PopGroup, PopoverFrame } from "../overlay/PopoverFrame";
import { Segmented } from "../ui/Segmented";

export interface LineLook {
  readonly color?: string;
  readonly width?: Width;
  readonly dash?: Dash;
  readonly opacity?: number;
}

const WIDTHS = [1, 2, 3, 4, 5] as const satisfies readonly Width[];
const DASHES = [
  { value: "solid", label: "실선" },
  { value: "dashed", label: "파선" },
  { value: "dotted", label: "점선" },
] as const satisfies readonly { value: Dash; label: string }[];
const DASH_PATTERN: Record<Dash, string | undefined> = { solid: undefined, dashed: "5 3", dotted: "1.5 2.5" };
const OPACITY_MIN_PERCENT = 10;

export function LineSample({ look, size = 28 }: { look: LineLook; size?: number }) {
  return (
    <svg viewBox={`0 0 ${size} 10`} width={size} height="10" aria-hidden="true" className="flex-none">
      <line x1="0" y1="5" x2={size} y2="5" stroke={look.color === undefined ? "currentColor" : drawingColor(look.color)} strokeOpacity={look.opacity} strokeWidth={look.width ?? 2} strokeDasharray={DASH_PATTERN[look.dash ?? "solid"]} />
    </svg>
  );
}

export function LineButton({ label, look, extra, capture, onChange }: {
  label: string;
  look: LineLook;
  extra?: ReactNode;
  capture(): () => void;
  onChange(patch: LineLook): void;
}) {
  const [open, setOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const customAnchor = useRef<HTMLButtonElement>(null);
  const restoreLine = useRef<(() => void) | null>(null);
  const restoreColor = useRef<(() => void) | null>(null);
  const mode = useThemeMode();
  const { color, width, dash, opacity } = look;
  const parts = [color === undefined ? null : "색", width === undefined ? null : "굵기", dash === undefined ? null : "모양"].filter((part) => part !== null);
  const name = `${label} ${parts.join("·")}`;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="cs-pick draw-line-btn"
        data-width={width}
        aria-label={name}
        title={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) restoreLine.current = capture();
          setOpen(!open);
        }}
      >
        <LineSample look={look} />
        <ChevronIcon />
      </button>
      {open && (
        <Popover
          data-chart-control
          anchor={anchor}
          solid
          settings
          {...besideStyleBar(anchor)}
          minTop={belowTopbar}
          role="dialog"
          aria-label={name}
          className="draw-line-pop"
          onClose={(reason) => {
            if (reason === "escape") restoreLine.current?.();
            setOpen(false);
          }}
        >
          <PopoverFrame>
            {color !== undefined && (
              <PopGroup label="색" aside={<button ref={customAnchor} type="button" className="win-text-btn" aria-haspopup="dialog" aria-expanded={customOpen} onClick={() => {
                if (!customOpen) restoreColor.current = capture();
                setCustomOpen(!customOpen);
              }}>다른 색 고르기</button>}>
                <div className="draw-line-colors"><ColorGrid label={`${label} 색`} selected={fromDrawingPaletteToken(color)} onChoose={(token) => onChange({ color: toDrawingPaletteToken(token) })} /></div>
                {customOpen && <ColorDialog label={`${label} 색`} initial={resolveColorHex(color, mode)} selectedToken={fromDrawingPaletteToken(color)} width={width ?? 2} trigger={customAnchor} startCustom onChoosePalette={(token) => onChange({ color: toDrawingPaletteToken(token) })} onChange={(hex) => onChange({ color: hex })} onRevert={() => restoreColor.current?.()} onClose={() => setCustomOpen(false)} />}
              </PopGroup>
            )}
            {width !== undefined && (
              <PopGroup label="굵기">
                <Segmented variant="plain" mode="pressed" className="pop-seg-full" label={`${label} 굵기`} value={String(width)}
                  options={WIDTHS.map((n) => ({ value: String(n), ariaLabel: `${n}px`, label: <LineSample look={{ width: n }} /> }))}
                  onChange={(next) => {
                    const picked = WIDTHS.find((n) => String(n) === next);
                    if (picked !== undefined) onChange({ width: picked });
                  }} />
              </PopGroup>
            )}
            {dash !== undefined && (
              <PopGroup label="모양">
                <Segmented variant="plain" mode="pressed" className="pop-seg-full" label={`${label} 모양`} value={dash}
                  options={DASHES.map((item) => ({ value: item.value, ariaLabel: item.label, label: <LineSample look={{ dash: item.value }} size={36} /> }))}
                  onChange={(next) => onChange({ dash: next })} />
              </PopGroup>
            )}
            {opacity !== undefined && (
              <label className="pop-row draw-line-opacity">
                <span className="pop-row-label">불투명도</span>
                <input type="range" aria-label={`${label} 불투명도`} min={OPACITY_MIN_PERCENT} max={100} step={1} value={Math.round(opacity * 100)} onChange={(e) => onChange({ opacity: Number(e.target.value) / 100 })} />
                <output>{Math.round(opacity * 100)}%</output>
              </label>
            )}
            {extra}
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
