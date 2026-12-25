import { INDICATOR_COLORS, indicatorCssColor, isIndicatorColor } from "../../chart/indicators/kinds";
import type { ScriptPlotSpec } from "../../wasm/script/script";
import { Select } from "../menu/Select";
import { ownNumber, type CodeNumber } from "./code/plots";
import { NumberStepper } from "./NumberStepper";
import type { PlotLook } from "./types";

const CYCLE: readonly string[] = INDICATOR_COLORS.slice(0, 8);
const VIEWS = [{ value: "line", label: "선" }, { value: "bar", label: "막대" }, { value: "area", label: "면" }, { value: "hidden", label: "숨김" }] as const;
const WIDTHS = [{ value: 1, label: "가늘게" }, { value: 2, label: "보통" }, { value: 3, label: "굵게" }] as const;
const PLACES = [{ value: "auto", label: "저절로" }, { value: "price", label: "봉 위" }, { value: "own", label: "아래 패널" }] as const;
const DEFAULT_WIDTH = 1;

export type Place = (typeof PLACES)[number]["value"];

export const nextColor = (color: string | null): string => CYCLE[(CYCLE.indexOf(color ?? "") + 1) % CYCLE.length]!;

const widthStep = (width: number) => (width < 1.5 ? 1 : width < 2.5 ? 2 : 3);

export interface PlotRowsProps {
  readonly plots: readonly ScriptPlotSpec[];
  readonly looks: readonly PlotLook[];
  readonly numbers: readonly CodeNumber[];
  readonly frozen: boolean;
  readonly place: Place;
  onPlotLook(label: string, patch: Partial<PlotLook>): void;
  onNumber(number: CodeNumber, value: number): void;
  onRemove(label: string): void;
  onAdd: (() => void) | null;
  onPlace(place: Place): void;
}

export function PlotRows({ plots, looks, numbers, frozen, place, onPlotLook, onNumber, onRemove, onAdd, onPlace }: PlotRowsProps) {
  if (plots.length === 0) return null;
  return (
    <section className="ci-group" aria-label="선">
      <h3>선</h3>
      {plots.map((plot) => {
        const look = looks.find((one) => one.label === plot.label);
        const color = look?.color ?? null;
        const number = ownNumber(numbers, plot.label);
        return (
          <div key={plot.label} className="ci-line">
            <button type="button" className="ci-swatch" aria-label={`${plot.label} 색 바꾸기`} title="누를 때마다 다음 색" onClick={() => onPlotLook(plot.label, { color: nextColor(color) })}>
              <i data-auto={color !== null ? undefined : plot.tone === "none" ? "plain" : "signed"} style={isIndicatorColor(color) ? { background: indicatorCssColor(color) } : undefined} />
            </button>
            <span className="ci-line-name">{plot.label}</span>
            {number && <NumberStepper name={`${plot.label} ${number.field.label}`} field={number.field} value={number.value} disabled={frozen} onChange={(value) => onNumber(number, value)} />}
            <Select label={`${plot.label} 모양`} className="ci-select" value={look?.view ?? plot.view} options={VIEWS} onChange={(view) => onPlotLook(plot.label, { view })} />
            <Select label={`${plot.label} 굵기`} className="ci-select" value={widthStep(look?.width ?? DEFAULT_WIDTH)} options={WIDTHS} onChange={(width) => onPlotLook(plot.label, { width })} />
            <button type="button" className="icon-btn" aria-label={`${plot.label} 선 지우기`} title={plots.length === 1 ? "선이 하나면 지울 수 없습니다" : "선 지우기"} disabled={frozen || plots.length === 1} onClick={() => onRemove(plot.label)}>×</button>
          </div>
        );
      })}
      {onAdd && <button type="button" className="btn btn-sm btn-ghost ci-add" disabled={frozen} onClick={onAdd}>＋ 선 추가</button>}
      <div className="ci-place">
        <span>그리는 자리</span>
        <Select label="그리는 자리" className="ci-select" value={place} options={PLACES} onChange={onPlace} />
      </div>
    </section>
  );
}
