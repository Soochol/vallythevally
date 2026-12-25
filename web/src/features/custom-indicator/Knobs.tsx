import { useRef } from "react";
import type { ScriptParamSpec } from "../../wasm/script/script";
import { freshName } from "./code/names";
import type { CodeNumber } from "./code/plots";
import { NumberStepper } from "./NumberStepper";

const FINE_STEPS = 100;

export interface KnobsProps {
  readonly params: readonly ScriptParamSpec[];
  readonly values: Readonly<Record<string, number>>;
  readonly loose: readonly CodeNumber[];
  readonly frozen: boolean;
  onParam(key: string, value: number, phase: "preview" | "commit"): void;
  onNumber(number: CodeNumber, value: number): void;
}

const keyOf = (param: ScriptParamSpec) => param.name ?? `#${param.id}`;

function stepOf(param: ScriptParamSpec): number {
  if (param.step !== null) return param.step;
  return [param.value, param.low, param.high].every(Number.isInteger) ? 1 : (param.high - param.low) / FINE_STEPS;
}

function Knob({ param, value, onParam }: { param: ScriptParamSpec; value: number; onParam: KnobsProps["onParam"] }) {
  const pending = useRef<number | null>(null);
  const name = param.label ?? param.name ?? "조절값";
  const commit = () => {
    if (pending.current === null) return;
    onParam(keyOf(param), pending.current, "commit");
    pending.current = null;
  };
  return (
    <label className="ci-knob">
      <span>{name}</span>
      <input
        type="range"
        aria-label={name}
        min={param.low}
        max={param.high}
        step={stepOf(param)}
        value={value}
        onChange={(event) => {
          pending.current = Number(event.target.value);
          onParam(keyOf(param), pending.current, "preview");
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <b className="num">{value}</b>
    </label>
  );
}

const ownerOf = (number: CodeNumber) => number.plot ?? number.variable ?? "계산";
const shortName = (number: CodeNumber) => `${ownerOf(number)} · ${number.field.label}`;

function looseNames(loose: readonly CodeNumber[]): string[] {
  const taken = new Set<string>();
  return loose.map((number) => {
    const shared = loose.filter((other) => shortName(other) === shortName(number)).length > 1;
    const name = freshName(shared ? `${ownerOf(number)} · ${number.of} ${number.field.label}` : shortName(number), taken);
    taken.add(name);
    return name;
  });
}

export function Knobs({ params, values, loose, frozen, onParam, onNumber }: KnobsProps) {
  if (params.length === 0 && loose.length === 0) return null;
  const names = looseNames(loose);
  return (
    <section className="ci-group" aria-label="조절값">
      <h3>조절값</h3>
      {params.map((param) => <Knob key={keyOf(param)} param={param} value={values[keyOf(param)] ?? param.value} onParam={onParam} />)}
      {loose.map((number, index) => (
        <div key={names[index]} className="ci-loose">
          <span>{names[index]}</span>
          <NumberStepper name={names[index]!} field={number.field} value={number.value} disabled={frozen} onChange={(value) => onNumber(number, value)} />
        </div>
      ))}
    </section>
  );
}
