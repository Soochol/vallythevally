import { DAY_LEVEL_META, type DayLevelGroup, type DayLevelLine, type DayLevelMeta, type DayLevelsSettings } from "../../chart/dayLevels";
import type { ChartSettings } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropPills, DropRow } from "../overlay/SettingsDrop";
import { LinePill } from "./LineStyleButton";

const GROUPS = [
  { group: "today", label: "당일" },
  { group: "prev", label: "전일" },
] as const satisfies readonly { group: DayLevelGroup; label: string }[];
const BASE_PRICE_TITLE = "전 거래일 KRX 정규장 종가(15:30)";

const withLine = (levels: DayLevelsSettings, { key }: DayLevelMeta, patch: Partial<DayLevelLine>): DayLevelsSettings => ({
  ...levels,
  lines: { ...levels.lines, [key]: { ...levels.lines[key], ...patch } },
});

export function DayLevelsSection({ cellId, value, onPeek }: {
  readonly cellId: WindowId;
  readonly value: DayLevelsSettings;
  readonly onPeek: (change: ((saved: ChartSettings) => ChartSettings) | null) => void;
}) {
  const { setDayLevels } = useLayoutStore.getState();

  return (
    <>
      {GROUPS.map(({ group, label }) => (
        <DropRow key={group} label={label} name={`${label} 가격 선`}>
          <DropPills>
            {DAY_LEVEL_META.filter((meta) => meta.group === group).map((meta) => (
              <LinePill
                key={meta.key}
                label={meta.shortLabel}
                name={meta.chartLabel}
                switchName={`${meta.chartLabel} 선`}
                title={meta.key === "prevBase" ? BASE_PRICE_TITLE : undefined}
                line={value.lines[meta.key]}
                onPeek={(patch) => onPeek(patch && ((saved) => ({ ...saved, dayLevels: withLine(saved.dayLevels, meta, patch) })))}
                onChange={(patch) => setDayLevels(cellId, withLine(value, meta, patch))}
              />
            ))}
          </DropPills>
        </DropRow>
      ))}
      {DAY_LEVEL_META.some((meta) => value.lines[meta.key].on) && (
        <DropRow label="" name="당일·전일 가격 선 표시">
          <DropPills>
            <PopToggle
              label="이름과 가격 표시"
              ariaLabel="선 이름과 가격 표시"
              title="켠 선마다 왼쪽 끝에 이름, 가격축에 가격"
              checked={value.showAxisLabels}
              onPeek={(showAxisLabels) => onPeek(showAxisLabels === null ? null : (saved) => ({ ...saved, dayLevels: { ...saved.dayLevels, showAxisLabels } }))}
              onChange={(showAxisLabels) => setDayLevels(cellId, { ...value, showAxisLabels })}
            />
            <PopToggle label="화면 밖 선도 보이게" title="켜면 화면 밖 선도 보이게 Y축 범위를 넓힘" checked={value.fitToScale} onChange={(fitToScale) => setDayLevels(cellId, { ...value, fitToScale })} />
          </DropPills>
        </DropRow>
      )}
    </>
  );
}
