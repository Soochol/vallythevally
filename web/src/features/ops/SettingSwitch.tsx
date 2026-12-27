import { HelpTip, type HelpText } from "../ui/HelpTip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";

interface Props<T extends string> {
  readonly name: string;
  readonly help: HelpText;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly disabled: boolean;
  readonly note?: string | null;
  readonly failure: string | null;
  onChange(value: T): void;
}

export function SettingSwitch<T extends string>({ name, help, options, value, disabled, note = null, failure, onChange }: Props<T>) {
  return (
    <div className="ops-setting">
      <div className="ops-switch" data-help-row>
        <span className="ops-switch-name">
          {name}
          <HelpTip name={name} help={help} />
        </span>
        <Segmented
          label={name}
          size="sm"
          variant="plain"
          options={options}
          value={value}
          disabled={disabled}
          onChange={(next) => {
            if (next !== value) onChange(next);
          }}
        />
      </div>
      {note !== null && <p className="ops-note">{note}</p>}
      {failure !== null && <p role="alert" className="ops-error">{failure}</p>}
    </div>
  );
}
