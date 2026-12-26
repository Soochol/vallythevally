import { useRef } from "react";
import { customParamKey as keyOf, paramGrid, paramValue } from "../../chart/indicators/custom";
import type { ScriptParamSpec } from "../../wasm/script/script";

export interface KnobsProps {
  readonly params: readonly ScriptParamSpec[];
  readonly values: Readonly<Record<string, number>>;
  onParam(key: string, value: number, phase: "preview" | "commit"): void;
}

const FINE_STEPS = 100;

const stepOf = (param: ScriptParamSpec) => paramGrid(param) ?? (param.high - param.low) / FINE_STEPS;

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

export function Knobs({ params, values, onParam }: KnobsProps) {
  if (params.length === 0) return null;
  return (
    <section className="ci-group" aria-label="조절값">
      <h3>조절값</h3>
      {params.map((param) => <Knob key={keyOf(param)} param={param} value={paramValue(param, values)} onParam={onParam} />)}
    </section>
  );
}
