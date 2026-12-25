import { useRef, useState } from "react";
import type { DayLevelColor, DayLevelDash } from "../../chart/dayLevels";
import type { LineWidth } from "../../chart/settings";
import { isPaletteColorToken, paletteCssVar } from "../../lib/colors";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { ColorTable } from "../color/ColorTable";
import { PopGroup, PopoverFrame } from "../overlay/PopoverFrame";
import { Segmented, type SegmentedOption } from "../ui/Segmented";

export interface LineStyle {
  readonly color: DayLevelColor;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
}

const WIDTHS = [1, 2, 3, 4, 5] as const satisfies readonly LineWidth[];
const WIDTH_OPTIONS = WIDTHS.map((width): SegmentedOption<string> => ({ value: String(width), label: `${width}px` }));
const DASH_OPTIONS = [
  { value: "solid", label: "실선" },
  { value: "dashed", label: "파선" },
  { value: "dotted", label: "점선" },
] as const satisfies readonly SegmentedOption<DayLevelDash>[];
const DASH_PATTERN: Record<DayLevelDash, string | undefined> = { solid: undefined, dashed: "5 3", dotted: "1.5 2.5" };

export function LineStyleButton({ label, line, onChange }: {
  readonly label: string;
  readonly line: LineStyle;
  readonly onChange: (patch: Partial<LineStyle>) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { color, width, dash } = line;
  const name = `${label} 색·굵기·모양`;

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="cs-pick"
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={name}
        onClick={() => setOpen((shown) => !shown)}
      >
        <svg viewBox="0 0 36 10" width="36" height="10" aria-hidden="true">
          <line x1="0" y1="5" x2="36" y2="5" stroke={isPaletteColorToken(color) ? paletteCssVar(color) : color} strokeWidth={width} strokeDasharray={DASH_PATTERN[dash]} />
        </svg>
        <ChevronIcon />
      </button>
      {open && (
        <Popover
          anchor={anchor}
          solid
          placement="bottom"
          minTop={belowTopbar}
          releasesClick={(target) => anchor.current?.contains(target) === true}
          role="dialog"
          aria-label={name}
          className="cs-line-pop"
          onClose={() => setOpen(false)}
        >
          <PopoverFrame>
            <ColorTable label={`${label} 색`} value={color} width={width} onChange={(next) => onChange({ color: next })} />
            <PopGroup label="굵기">
              <Segmented variant="plain" mode="pressed" label={`${label} 굵기`} className="pop-seg-full" options={WIDTH_OPTIONS} value={String(width)}
                onChange={(next) => {
                  const picked = WIDTHS.find((candidate) => String(candidate) === next);
                  if (picked !== undefined) onChange({ width: picked });
                }} />
            </PopGroup>
            <PopGroup label="모양">
              <Segmented variant="plain" mode="pressed" label={`${label} 모양`} className="pop-seg-full" options={DASH_OPTIONS} value={dash} onChange={(next) => onChange({ dash: next })} />
            </PopGroup>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
