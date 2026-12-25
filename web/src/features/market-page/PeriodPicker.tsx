import { Segmented } from "../ui/Segmented";
import { canUseUnit, FLOW_PERIODS, FLOW_UNIT_LABEL, FLOW_UNITS, PERIOD_LABEL, type FlowPeriod, type FlowUnit } from "./flowPeriod";

export interface PeriodPickerProps {
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly periods?: readonly FlowPeriod[];
  readonly onPeriodChange: (next: FlowPeriod) => void;
  readonly onUnitChange: (next: FlowUnit) => void;
}

export function PeriodPicker({ period, unit, periods = FLOW_PERIODS, onPeriodChange, onUnitChange }: PeriodPickerProps) {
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
      <Segmented label="기간" mode="pressed" size="sm" className="mk-flow-period" value={period} options={periods.map((value) => ({ value, label: PERIOD_LABEL[value] }))} onChange={onPeriodChange} />
    </div>
  );
}
