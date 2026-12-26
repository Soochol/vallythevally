import { Segmented, type SegmentedOption } from "../ui/Segmented";

export function PhoneViewChoice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  readonly label: string;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T | null;
  readonly onChange: (value: T) => void;
}) {
  return (
    <div className="phone-view-choice">
      <Segmented label={label} options={options} value={value} onChange={onChange} />
    </div>
  );
}
