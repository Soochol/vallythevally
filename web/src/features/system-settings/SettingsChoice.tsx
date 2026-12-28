import { useSlidingPlate } from "../overlay/slidingPlate";
import { Segmented, type SegmentedOption } from "../ui/Segmented";

interface Props<T extends string> {
  readonly label: string;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly disabled?: boolean;
  readonly describedBy?: string;
  readonly onChange: (value: T) => void;
}

const chosenOption = (box: HTMLElement) => box.querySelector<HTMLElement>("[role=radio][aria-checked=true]");

export function SettingsChoice<T extends string>({ label, options, value, disabled, describedBy, onChange }: Props<T>) {
  const { box, plate } = useSlidingPlate<HTMLDivElement>("x", chosenOption);
  return (
    <div ref={box} className="sys-choice">
      <span ref={plate} className="drop-plate" aria-hidden="true" />
      <Segmented variant="plain" label={label} options={options} value={value} disabled={disabled} describedBy={describedBy} onChange={onChange} />
    </div>
  );
}
