import { useRef } from "react";
import type { DayLevelColor, DayLevelDash } from "../../chart/dayLevels";
import type { LineWidth } from "../../chart/settings";
import { isPaletteColorToken, paletteCssVar, paletteTokenName } from "../../lib/colors";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { ColorTable } from "../color/ColorTable";
import { DashInput, WidthInput } from "../drawings/StyleFields";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Switch } from "../ui/Switch";

export interface LineSetting {
  readonly on: boolean;
  readonly color: DayLevelColor;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
}

export function LineSettingRow({
  name,
  label,
  switchLabel,
  level,
  line,
  fullName = false,
  colorOpen,
  onToggleColor,
  onCloseColor,
  onChange,
}: {
  readonly name: string;
  readonly label: string;
  readonly switchLabel: string;
  readonly level: string;
  readonly line: LineSetting;
  readonly fullName?: boolean;
  readonly colorOpen: boolean;
  readonly onToggleColor: () => void;
  readonly onCloseColor: () => void;
  readonly onChange: (patch: Partial<LineSetting>) => void;
}) {
  const colorAnchor = useRef<HTMLButtonElement>(null);
  const { color } = line;
  const swatchCss = isPaletteColorToken(color) ? paletteCssVar(color) : color;
  const colorLabel = isPaletteColorToken(color) ? paletteTokenName(color) : color.toUpperCase();

  return (
    <div className="cs-level-row" data-level={level} data-off={line.on ? undefined : "true"} data-full-name={fullName ? "" : undefined}>
      <Switch
        size="sm"
        ariaLabel={switchLabel}
        checked={line.on}
        onChange={(on) => {
          if (!on && colorOpen) onCloseColor();
          onChange({ on });
        }}
      />
      <span className="cs-level-name">{name}</span>
      <button
        ref={colorAnchor}
        type="button"
        className="cs-level-color"
        aria-label={`${label} 색`}
        aria-haspopup="dialog"
        aria-expanded={colorOpen && line.on}
        disabled={!line.on}
        onClick={onToggleColor}
      >
        <i className="cs-level-swatch" style={{ background: line.on ? swatchCss : "var(--text-off)" }} aria-hidden="true" />
        <span className="cs-level-color-name">{colorLabel}</span>
      </button>
      <WidthInput
        label={`${label} 굵기`}
        value={line.width}
        disabled={!line.on}
        showTriggerIcon={false}
        onChange={(width) => onChange({ width })}
      />
      <DashInput
        label={`${label} 모양`}
        value={line.dash}
        disabled={!line.on}
        showTriggerIcon={false}
        onChange={(dash) => onChange({ dash })}
      />
      {colorOpen && line.on && (
        <Popover
          anchor={colorAnchor}
          solid
          placement="bottom"
          minTop={belowTopbar}
          releasesClick={(target) => colorAnchor.current?.contains(target) === true}
          role="dialog"
          aria-label={`${label} 색`}
          className="cs-level-color-pop"
          onClose={onCloseColor}
        >
          <PopoverFrame>
            <ColorTable
              label={`${label} 색`}
              value={color}
              width={line.width}
              onChange={(next) => onChange({ color: next })}
            />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
