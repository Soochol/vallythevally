import { useRef, useState } from "react";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { PopItem, PopoverFrame, PopRow } from "../overlay/PopoverFrame";

export interface BarCountOption {
  readonly value: number | null;
  readonly label: string;
  readonly title?: string;
}

export function BarCountPicker({ label, inputLabel, placeholder, min, max, value, options, onSelect, onCommitText }: {
  readonly label: string;
  readonly inputLabel: string;
  readonly placeholder: string;
  readonly min: number;
  readonly max: number;
  readonly value: number | null;
  readonly options: readonly BarCountOption[];
  readonly onSelect: (value: number | null) => void;
  readonly onCommitText: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const shown = options.find((option) => option.value === value)?.label ?? `${value}봉`;
  const close = (commit: boolean) => {
    if (commit && draft !== null) onCommitText(draft);
    setDraft(null);
    setOpen(false);
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="cs-pick"
        aria-label={`${label} ${shown}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(true) : setOpen(true))}
      >
        <span>{shown}</span>
        <ChevronIcon />
      </button>
      {open && (
        <Popover
          anchor={anchor}
          solid
          placement="bottom"
          minTop={belowTopbar}
          releasesClick={(target) => anchor.current?.contains(target) === true}
          role="dialog"
          aria-label={label}
          className="cs-count-pop"
          onClose={(reason) => close(reason === "outside")}
        >
          <PopoverFrame>
            <div role="radiogroup" aria-label={label}>
              {options.map((option) => (
                <PopItem key={option.label} role="radio" selected={option.value === value} title={option.title}
                  onClick={() => {
                    onSelect(option.value);
                    close(false);
                  }}>
                  {option.label}
                </PopItem>
              ))}
            </div>
            <PopRow label="직접 입력">
              <input
                type="number"
                inputMode="numeric"
                min={min}
                max={max}
                step={1}
                aria-label={inputLabel}
                placeholder={placeholder}
                className="ui-field cs-input"
                value={draft ?? (value === null ? "" : String(value))}
                onChange={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  close(true);
                }}
              />
            </PopRow>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
