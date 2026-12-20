import { useRef, useState } from "react";
import {
  DAY_LEVEL_META,
  type DayLevelColor,
  type DayLevelKey,
  type DayLevelLine,
  type DayLevelMeta,
  type DayLevelsSettings,
} from "../../chart/dayLevels";
import type { WindowId } from "../../layout/kinds";
import { isPaletteColorToken, paletteCssVar, paletteTokenName } from "../../lib/colors";
import { useLayoutStore } from "../../stores/layout";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { ColorTable } from "../color/ColorTable";
import { DashInput, WidthInput } from "../drawings/StyleFields";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Switch } from "../ui/Switch";

const TODAY_META = DAY_LEVEL_META.filter((meta) => meta.group === "today");
const PREV_META = DAY_LEVEL_META.filter((meta) => meta.group === "prev");

const swatchCss = (color: DayLevelColor): string =>
  isPaletteColorToken(color) ? paletteCssVar(color) : color;

const colorLabel = (color: DayLevelColor): string =>
  isPaletteColorToken(color) ? paletteTokenName(color) : color.toUpperCase();

function DayLevelRow({
  meta,
  line,
  colorOpen,
  onToggleColor,
  onCloseColor,
  onChange,
}: {
  readonly meta: DayLevelMeta;
  readonly line: DayLevelLine;
  readonly colorOpen: boolean;
  readonly onToggleColor: () => void;
  readonly onCloseColor: () => void;
  readonly onChange: (patch: Partial<DayLevelLine>) => void;
}) {
  const colorAnchor = useRef<HTMLButtonElement>(null);

  return (
    <div className="cs-level-row" data-level={meta.key} data-off={line.on ? undefined : "true"}>
      <Switch
        size="sm"
        ariaLabel={`${meta.chartLabel} 선`}
        checked={line.on}
        onChange={(on) => {
          if (!on && colorOpen) onCloseColor();
          onChange({ on });
        }}
      />
      <span className="cs-level-name">{meta.shortLabel}</span>
      <button
        ref={colorAnchor}
        type="button"
        className="cs-level-color"
        aria-label={`${meta.chartLabel} 색`}
        aria-haspopup="dialog"
        aria-expanded={colorOpen && line.on}
        disabled={!line.on}
        onClick={onToggleColor}
      >
        <i className="cs-level-swatch" style={{ background: line.on ? swatchCss(line.color) : "var(--text-off)" }} aria-hidden="true" />
        <span className="cs-level-color-name">{colorLabel(line.color)}</span>
      </button>
      <WidthInput
        label={`${meta.chartLabel} 굵기`}
        value={line.width}
        disabled={!line.on}
        showTriggerIcon={false}
        onChange={(width) => onChange({ width })}
      />
      <DashInput
        label={`${meta.chartLabel} 모양`}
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
          aria-label={`${meta.chartLabel} 색`}
          className="cs-level-color-pop"
          onClose={onCloseColor}
        >
          <PopoverFrame>
            <ColorTable
              label={`${meta.chartLabel} 색`}
              value={line.color}
              width={line.width}
              onChange={(color) => onChange({ color })}
            />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}

export function DayLevelsSection({
  cellId,
  value,
}: {
  readonly cellId: WindowId;
  readonly value: DayLevelsSettings;
}) {
  const { setDayLevels } = useLayoutStore.getState();
  const [openColorKey, setOpenColorKey] = useState<DayLevelKey | null>(null);

  const patchLine = (key: DayLevelKey, patch: Partial<DayLevelLine>) => {
    setDayLevels(cellId, {
      ...value,
      lines: { ...value.lines, [key]: { ...value.lines[key], ...patch } },
    });
  };

  const renderGroup = (label: string, entries: readonly DayLevelMeta[]) => (
    <div className="cs-level-group">
      <div className="cs-level-group-label">{label}</div>
      {entries.map((meta) => (
        <DayLevelRow
          key={meta.key}
          meta={meta}
          line={value.lines[meta.key]}
          colorOpen={openColorKey === meta.key}
          onToggleColor={() => setOpenColorKey((prev) => (prev === meta.key ? null : meta.key))}
          onCloseColor={() => setOpenColorKey((prev) => (prev === meta.key ? null : prev))}
          onChange={(patch) => patchLine(meta.key, patch)}
        />
      ))}
    </div>
  );

  return (
    <div className="cs-levels">
      {renderGroup("당일", TODAY_META)}
      {renderGroup("전일", PREV_META)}
      <p className="cs-note">기준가: 전 거래일 KRX 정규장 종가(15:30)</p>
      <div className="cs-divider" />
      <Switch
        checked={value.showAxisLabels}
        size="sm"
        className="cs-switch"
        label={
          <span className="cs-switch-text">
            <span className="cs-name">가격축에 값 표시</span>
            <span className="cs-detail">켠 선마다 왼쪽 끝에 이름, 가격축에 가격</span>
          </span>
        }
        onChange={(showAxisLabels) => setDayLevels(cellId, { ...value, showAxisLabels })}
      />
      <Switch
        checked={value.fitToScale}
        size="sm"
        className="cs-switch"
        label={
          <span className="cs-switch-text">
            <span className="cs-name">선까지 축에 맞춤</span>
            <span className="cs-detail">켜면 화면 밖 선도 보이게 Y축 범위를 넓힘</span>
          </span>
        }
        onChange={(fitToScale) => setDayLevels(cellId, { ...value, fitToScale })}
      />
    </div>
  );
}
