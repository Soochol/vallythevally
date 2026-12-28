import { type ReactNode, useRef, useState } from "react";
import { drawingColor } from "../../chart/drawings/DrawingLayer";
import type { Dash, Width } from "../../chart/drawings/types";
import { besideStyleBar } from "./styleBarSpot";
import { fromDrawingPaletteToken, isPaletteColorToken, toDrawingPaletteToken } from "../../lib/colors";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { LineLookPanel } from "../chart-settings/LineLookPanel";
import { LineSample } from "../chart-settings/LineSample";
import { lineLookName } from "../chart-settings/LineStyleButton";
import { PopoverFrame } from "../overlay/PopoverFrame";

export interface LineLook {
  readonly color?: string;
  readonly width?: Width;
  readonly dash?: Dash;
  readonly opacity?: number;
}

export function LineButton({ label, title, look, extra, capture, onChange }: {
  label: string;
  title?: string;
  look: LineLook;
  extra?: ReactNode;
  capture(): () => void;
  onChange(patch: LineLook): void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const restoreLine = useRef<(() => void) | null>(null);
  const { color, width, dash, opacity } = look;
  const css = color === undefined ? "currentColor" : drawingColor(color);
  const name = lineLookName(label, look);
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
        <LineSample css={css} width={width} dash={dash} opacity={opacity} />
        <ChevronIcon />
      </button>
      {open && (
        <Popover
          data-chart-control
          data-drop=""
          data-bud=""
          anchor={anchor}
          solid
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
            <LineLookPanel<string>
              label={label}
              title={title}
              color={color === undefined ? null : fromDrawingPaletteToken(color) ?? color}
              css={css}
              width={width}
              dash={dash}
              opacity={opacity}
              capture={capture}
              onChange={(patch) => onChange(isPaletteColorToken(patch.color) ? { ...patch, color: toDrawingPaletteToken(patch.color) } : patch)}
            />
            {extra}
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
