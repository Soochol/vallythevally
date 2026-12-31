import { useId, useRef } from "react";
import { smoothPath } from "../income/incomeGraph";
import { PnlGradients } from "../income/PnlGradients";
import { pnlColor } from "../pnlTone";
import { useBoxSize } from "../useBoxSize";
import { hasNumber, type RuleFinding, type RuleTrial } from "./ruleFinder";
import { effectText, ruleName, ruleValue, type SymbolName } from "./ruleText";

interface ScaleBox {
  readonly width: number;
  readonly side: number;
  readonly top: number;
  readonly bottom: number;
}

function sweepScale(trials: readonly RuleTrial[], { width, side, top, bottom }: ScaleBox) {
  const values = trials.map(({ difference }) => difference);
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const xOf = (index: number): number => side + ((width - side * 2) * index) / Math.max(1, trials.length - 1);
  const yOf = (value: number): number => top + ((high - value) / (high - low || 1)) * (bottom - top);
  return { xOf, yOf, zeroY: yOf(0), line: smoothPath(values.map((value, index) => ({ x: xOf(index), y: yOf(value) }))) };
}

const SPARK = { width: 132, height: 36 } as const;
const SPARK_BARS = 9;
const SPARK_GAP = 3;

export function RuleSpark({ finding, picked }: { finding: RuleFinding; picked: number }) {
  const numeric = hasNumber(finding.kind);
  const trials = numeric ? finding.trials : finding.trials.slice(0, SPARK_BARS);
  const { xOf, yOf, zeroY, line } = sweepScale(trials, { width: SPARK.width, side: 6, top: 5, bottom: SPARK.height - 5 });
  const barWidth = Math.min(12, (SPARK.width - 12) / trials.length - SPARK_GAP);
  return (
    <svg className="jrn-rule-spark" width={SPARK.width} height={SPARK.height} aria-hidden="true">
      <line className="jrn-income-zero" x1={0} x2={SPARK.width} y1={zeroY} y2={zeroY} />
      {numeric ? (
        <>
          <path d={line} />
          <circle cx={xOf(picked)} cy={yOf(trials[picked]!.difference)} r={4.5} fill={pnlColor(trials[picked]!.difference)} stroke="var(--page-bg)" strokeWidth={2} />
        </>
      ) : trials.map(({ spec, difference }, index) => (
        <rect
          key={ruleName(spec, String)}
          x={6 + index * (barWidth + SPARK_GAP)}
          width={barWidth}
          y={Math.min(zeroY, yOf(difference))}
          height={Math.max(1.5, Math.abs(zeroY - yOf(difference)))}
          rx={2}
          fill={index === picked ? pnlColor(difference) : "var(--text-3)"}
          opacity={index === picked ? 1 : 0.35}
        />
      ))}
    </svg>
  );
}

interface SweepProps {
  readonly finding: RuleFinding;
  readonly picked: number;
  readonly symbolName: SymbolName;
  readonly onPick: (index: number) => void;
}

const CURVE = { height: 212, side: 44, top: 40, bottom: 168 } as const;
const LISTED_TRIALS = 7;

const trialEffect = ({ changedCount, difference }: RuleTrial): string => (changedCount === 0 ? "없음" : effectText(difference));

function SweepCurve({ finding, picked, symbolName, onPick }: SweepProps) {
  const box = useRef<HTMLDivElement>(null);
  const { width } = useBoxSize(box);
  const id = useId().replace(/[^\w-]/g, "");
  const { trials } = finding;
  const { xOf, yOf, zeroY, line } = sweepScale(trials, { width, ...CURVE });
  const step = (width - CURVE.side * 2) / Math.max(1, trials.length - 1);
  return (
    <div ref={box} className="jrn-rule-sweep" role="group" aria-label="값마다 달라지는 손익" style={{ height: CURVE.height }}>
      {width > 0 && (
        <svg aria-hidden="true">
          <defs>
            <PnlGradients id={id} top={CURVE.top} bottom={CURVE.bottom} zeroY={zeroY} />
          </defs>
          <line className="jrn-income-zero" x1={0} x2={width} y1={zeroY} y2={zeroY} />
          <path d={`${line}L${xOf(trials.length - 1)} ${zeroY}L${xOf(0)} ${zeroY}Z`} fill={`url(#${id}-area)`} />
          <path className="jrn-income-line" d={line} stroke={`url(#${id}-line)`} />
          <line className="jrn-rule-drop" x1={xOf(picked)} x2={xOf(picked)} y1={yOf(trials[picked]!.difference)} y2={CURVE.height - 26} />
        </svg>
      )}
      {trials.map((trial, index) => (
        <button
          key={ruleValue(trial.spec, symbolName)}
          type="button"
          aria-pressed={index === picked}
          aria-label={`${ruleValue(trial.spec, symbolName)} ${trialEffect(trial)}`}
          style={{ left: xOf(index) - step / 2, width: step, "--dot-y": `${yOf(trial.difference)}px`, "--dot": pnlColor(trial.difference) } as React.CSSProperties}
          onClick={() => onPick(index)}
        >
          <i aria-hidden="true" />
          <b>{trialEffect(trial)}</b>
          <span>{ruleValue(trial.spec, symbolName)}</span>
        </button>
      ))}
    </div>
  );
}

function SweepBars({ finding, picked, symbolName, onPick }: SweepProps) {
  const trials = finding.trials.slice(0, LISTED_TRIALS);
  const strongest = Math.max(1, ...trials.map(({ difference }) => Math.abs(difference)));
  return (
    <div className="jrn-rule-bars" role="group" aria-label="고르는 것마다 달라지는 손익">
      {trials.map((trial, index) => (
        <button key={ruleName(trial.spec, symbolName)} type="button" aria-pressed={index === picked} onClick={() => onPick(index)}>
          <span>{ruleName(trial.spec, symbolName)}</span>
          <i aria-hidden="true">
            <i style={{ width: `${Math.max(1, (Math.abs(trial.difference) / strongest) * 100)}%`, background: pnlColor(trial.difference) }} />
          </i>
          <b>{trialEffect(trial)}</b>
        </button>
      ))}
    </div>
  );
}

export const RuleSweep = (props: SweepProps) => (hasNumber(props.finding.kind) ? <SweepCurve {...props} /> : <SweepBars {...props} />);
