import type { CSSProperties } from "react";

interface Props {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
  readonly onChange: (value: number) => void;
  readonly onSettled: () => void;
}

type FillStyle = CSSProperties & { readonly "--density-fill": string };

export function LevelSlider({ label, value, max, step, unit = "", onChange, onSettled }: Props) {
  const style: FillStyle = { "--density-fill": `${(value / max) * 100}%` };
  return (
    <div className="snd-level">
      <div className="ui-density-slider" style={style}>
        <div className="ui-density-track" aria-hidden="true"><div className="ui-density-fill" /></div>
        <input
          type="range"
          className="ui-density-input"
          aria-label={label}
          aria-valuetext={`${value}${unit}`}
          min={0}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          onPointerUp={onSettled}
          onKeyUp={onSettled}
        />
      </div>
      <output className="num">{value}{unit}</output>
    </div>
  );
}
