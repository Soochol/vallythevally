import { DAY_LEVEL_META, type DayLevelGroup, type DayLevelLine, type DayLevelMeta, type DayLevelsSettings } from "../../chart/dayLevels";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { PopRow, PopToggle, PopToggles } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";
import { LineStyleButton } from "./LineStyleButton";

const GROUPS = [
  { group: "today", label: "당일" },
  { group: "prev", label: "전일" },
] as const satisfies readonly { group: DayLevelGroup; label: string }[];
const BASE_PRICE_TITLE = "전 거래일 KRX 정규장 종가(15:30)";

export function DayLevelsSection({ cellId, value }: { readonly cellId: WindowId; readonly value: DayLevelsSettings }) {
  const { setDayLevels } = useLayoutStore.getState();
  const patchLine = ({ key }: DayLevelMeta, patch: Partial<DayLevelLine>) => {
    setDayLevels(cellId, { ...value, lines: { ...value.lines, [key]: { ...value.lines[key], ...patch } } });
  };
  const shown = DAY_LEVEL_META.filter((meta) => value.lines[meta.key].on);

  return (
    <>
      {GROUPS.map(({ group, label }) => (
        <PopRow key={group} label={label}>
          <div role="group" aria-label={`${label} 가격 선`} className="cs-chips">
            {DAY_LEVEL_META.filter((meta) => meta.group === group).map((meta) => (
              <TextButton
                key={meta.key}
                pressed={value.lines[meta.key].on}
                aria-label={`${meta.chartLabel} 선`}
                title={meta.key === "prevBase" ? BASE_PRICE_TITLE : undefined}
                onClick={() => patchLine(meta, { on: !value.lines[meta.key].on })}
              >
                {meta.shortLabel}
              </TextButton>
            ))}
          </div>
        </PopRow>
      ))}
      {shown.map((meta) => (
        <PopRow key={meta.key} label={meta.chartLabel}>
          <LineStyleButton label={meta.chartLabel} line={value.lines[meta.key]} onChange={(patch) => patchLine(meta, patch)} />
        </PopRow>
      ))}
      {shown.length > 0 && (
        <PopToggles>
          <PopToggle label="이름과 가격 표시" ariaLabel="선 이름과 가격 표시" title="켠 선마다 왼쪽 끝에 이름, 가격축에 가격" checked={value.showAxisLabels} onChange={(showAxisLabels) => setDayLevels(cellId, { ...value, showAxisLabels })} />
          <PopToggle label="화면 밖 선도 보이게" title="켜면 화면 밖 선도 보이게 Y축 범위를 넓힘" checked={value.fitToScale} onChange={(fitToScale) => setDayLevels(cellId, { ...value, fitToScale })} />
        </PopToggles>
      )}
    </>
  );
}
