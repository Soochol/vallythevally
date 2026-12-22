import { Segmented } from "../ui/Segmented";
import { canUseUnit, FLOW_PERIODS, FLOW_UNIT_LABEL, FLOW_UNITS, PERIOD_LABEL, type FlowPeriod, type FlowUnit } from "./flowPeriod";

const PERIOD_OPTIONS = FLOW_PERIODS.map((period) => ({ value: period, label: PERIOD_LABEL[period] }));

export interface PeriodPickerProps {
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly onPeriodChange: (next: FlowPeriod) => void;
  readonly onUnitChange: (next: FlowUnit) => void;
}

export function PeriodPicker({ period, unit, onPeriodChange, onUnitChange }: PeriodPickerProps) {
  return (
    <div className="mk-period-pick">
      <Segmented
        label="단위"
        mode="pressed"
        size="sm"
        value={period === "today" ? "day" : unit}
        options={FLOW_UNITS.map((value) => ({ value, label: FLOW_UNIT_LABEL[value], disabled: !canUseUnit(period, value) }))}
        onChange={onUnitChange}
      />
      <Segmented label="기간" mode="pressed" size="sm" className="mk-flow-period" value={period} options={PERIOD_OPTIONS} onChange={onPeriodChange} />
    </div>
  );
}
