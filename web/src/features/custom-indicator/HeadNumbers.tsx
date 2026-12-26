import { useEffect, useRef, useState } from "react";
import { scrubbedNumber, steppedNumber, type StepDirection } from "../../chart/indicators/scrubValue";
import { attachValueScrub } from "../../chart/indicators/valueScrub";
import { freshName } from "./code/names";
import type { CodeNumber } from "./code/plots";

export interface HeadNumbersProps {
  readonly numbers: readonly CodeNumber[];
  readonly keys: readonly (string | null)[] | null;
  readonly frozen: boolean;
  onNumber(index: number, value: number): void;
}

const ownerOf = (number: CodeNumber) => number.plot ?? number.variable ?? "계산";
const shortName = (number: CodeNumber) => `${ownerOf(number)} · ${number.field.label}`;

function namesOf(shown: readonly CodeNumber[]): string[] {
  const taken = new Set<string>();
  return shown.map((number) => {
    const shared = shown.filter((other) => shortName(other) === shortName(number)).length > 1;
    const name = freshName(shared ? `${ownerOf(number)} · ${number.of} ${number.field.label}` : shortName(number), taken);
    taken.add(name);
    return name;
  });
}

function shownIndexes(numbers: readonly CodeNumber[], keys: HeadNumbersProps["keys"]): number[] {
  const loose = (index: number) => {
    const { plot } = numbers[index]!;
    return plot === null || numbers.filter((number) => number.plot === plot).length > 1;
  };
  return numbers.map((_, index) => index).filter((index) => {
    const key = keys?.[index] ?? null;
    return key === null ? loose(index) : keys!.indexOf(key) === index;
  });
}

function HeadNumber({ name, number, frozen, onChange }: { name: string; number: CodeNumber; frozen: boolean; onChange(value: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const latest = useRef({ number, frozen, onChange });
  latest.current = { number, frozen, onChange };
  const typing = draft !== null;

  const step = (direction: StepDirection) => {
    const { number: held, onChange: change } = latest.current;
    const next = steppedNumber(held.field, held.value, direction);
    if (next !== held.value) change(next);
  };

  useEffect(() => {
    const element = button.current;
    if (!element) return;
    return attachValueScrub(element, {
      drag: () => {
        if (latest.current.frozen) return null;
        const { field, value: from } = latest.current.number;
        const to = (value: number) => {
          if (value !== latest.current.number.value) latest.current.onChange(value);
        };
        return { move: (dx) => to(scrubbedNumber(field, from, dx)), commit: () => {}, cancel: () => to(from) };
      },
      step: (direction) => {
        if (!latest.current.frozen) step(direction);
      },
    });
  }, [typing]);

  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const typed = Number(draft);
    const valid = draft.trim() !== "" && Number.isFinite(typed) && typed > 0 && (number.field.type === "float" || Number.isInteger(typed));
    if (valid && typed !== number.value) onChange(typed);
  };

  if (typing) {
    return (
      <input
        className="ci-knum"
        aria-label={name}
        inputMode="decimal"
        ref={(node) => node?.focus()}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          else if (event.key === "Escape") {
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
    );
  }
  return (
    <button
      ref={button}
      type="button"
      role="spinbutton"
      className="ci-knum"
      aria-label={name}
      aria-valuenow={number.value}
      title={`${name}: 좌우로 끌거나 눌러서 바꿉니다`}
      disabled={frozen}
      onClick={() => setDraft(String(number.value))}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        step(event.key === "ArrowUp" ? 1 : -1);
      }}
    >
      {number.value}
    </button>
  );
}

export function HeadNumbers({ numbers, keys, frozen, onNumber }: HeadNumbersProps) {
  const indexes = shownIndexes(numbers, keys);
  if (indexes.length === 0) return null;
  const names = namesOf(indexes.map((index) => numbers[index]!));
  return (
    <div className="ci-knums" role="group" aria-label="숫자 조절">
      {indexes.map((index, at) => <HeadNumber key={index} name={names[at]!} number={numbers[index]!} frozen={frozen} onChange={(value) => onNumber(index, value)} />)}
    </div>
  );
}
