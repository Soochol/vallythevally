import { useState } from "react";
import {
  DAY_LEVEL_META,
  type DayLevelKey,
  type DayLevelLine,
  type DayLevelMeta,
  type DayLevelsSettings,
} from "../../chart/dayLevels";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { Switch } from "../ui/Switch";
import { LineSettingRow } from "./LineSettingRow";

const TODAY_META = DAY_LEVEL_META.filter((meta) => meta.group === "today");
const PREV_META = DAY_LEVEL_META.filter((meta) => meta.group === "prev");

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
        <LineSettingRow
          key={meta.key}
          name={meta.shortLabel}
          label={meta.chartLabel}
          switchLabel={`${meta.chartLabel} 선`}
          level={meta.key}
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
