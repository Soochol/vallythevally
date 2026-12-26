import { INDICATOR_COLORS, indicatorCssColor, isIndicatorColor } from "../../chart/indicators/kinds";
import type { ScriptIndicator } from "../../wasm/script/script";
import { Select } from "../menu/Select";
import { ownNumber, type CodeNumber } from "./code/plots";
import { NumberStepper } from "./NumberStepper";
import type { Place, PlotLook } from "./types";

const CYCLE: readonly string[] = INDICATOR_COLORS.slice(0, 8);
const VIEWS = [{ value: "line", label: "선" }, { value: "bar", label: "막대" }, { value: "area", label: "면" }, { value: "hidden", label: "숨김" }] as const;
const WIDTHS = [{ value: 1, label: "가늘게" }, { value: 2, label: "보통" }, { value: 3, label: "굵게" }] as const;
const PLACES = [{ value: "auto", label: "저절로" }, { value: "price", label: "봉 위" }, { value: "own", label: "아래 패널" }] as const;
const SHOWN = [{ value: "shown", label: "보임" }, { value: "hidden", label: "숨김" }] as const;
const DEFAULT_WIDTH = 1;

export const nextColor = (color: string | null): string => CYCLE[(CYCLE.indexOf(color ?? "") + 1) % CYCLE.length]!;

const widthStep = (width: number) => (width < 1.5 ? 1 : width < 2.5 ? 2 : 3);

type Drawn = Pick<ScriptIndicator, "plots" | "marks" | "fills">;

export interface PlotRowsProps extends Drawn {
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

type Auto = "plain" | "neutral" | "signed";

function Swatch({ label, color, auto, split, onPick }: { label: string; color: string | null; auto: Auto; split: boolean; onPick: (color: string) => void }) {
  const chosen = isIndicatorColor(color) ? indicatorCssColor(color) : null;
  const background = chosen === null ? undefined : split ? `linear-gradient(135deg, ${chosen} 50%, var(--down) 50%)` : chosen;
  return (
    <button type="button" className="ci-swatch" aria-label={`${label} 색 바꾸기`} title="누를 때마다 다음 색" onClick={() => onPick(nextColor(color))}>
      <i data-auto={color !== null ? undefined : auto} style={background === undefined ? undefined : { background }} />
    </button>
  );
}

export function PlotRows({ plots, marks, fills, looks, numbers, frozen, place, onPlotLook, onNumber, onRemove, onAdd, onPlace }: PlotRowsProps) {
  const total = plots.length + marks.length + fills.length;
  if (total === 0) return null;
  const lookOf = (label: string) => looks.find((one) => one.label === label);
  const remove = (label: string, kind: "선" | "표시" | "채움") => (
    <button type="button" className="icon-btn" aria-label={`${label} ${kind} 지우기`} title={total === 1 ? "그릴 것이 하나면 지울 수 없습니다" : `${kind} 지우기`} disabled={frozen || total === 1} onClick={() => onRemove(label)}>×</button>
  );
  const shapes = (kind: "표시" | "채움", items: readonly { readonly label: string }[], auto: Auto) => items.length > 0 && (
    <section className="ci-group" aria-label={kind}>
      <h3>{kind}</h3>
      {items.map(({ label }) => {
        const look = lookOf(label);
        return (
          <div key={label} className="ci-line">
            <Swatch label={label} color={look?.color ?? null} auto={auto} split={false} onPick={(color) => onPlotLook(label, { color })} />
            <span className="ci-line-name">{label}</span>
            <Select label={`${label} 보이기`} className="ci-select" value={look?.view === "hidden" ? "hidden" : "shown"} options={SHOWN} onChange={(shown) => onPlotLook(label, { view: shown === "hidden" ? "hidden" : null })} />
            {remove(label, kind)}
          </div>
        );
      })}
    </section>
  );
  return (
    <>
      {plots.length > 0 && (
        <section className="ci-group" aria-label="선">
          <h3>선</h3>
          {plots.map((plot) => {
            const look = lookOf(plot.label);
            const number = ownNumber(numbers, plot.label);
            return (
              <div key={plot.label} className="ci-line">
                <Swatch label={plot.label} color={look?.color ?? null} auto={plot.colored || plot.tone !== "none" ? "signed" : "plain"} split={plot.colored} onPick={(color) => onPlotLook(plot.label, { color })} />
                <span className="ci-line-name">{plot.label}</span>
                {number && <NumberStepper name={`${plot.label} ${number.field.label}`} field={number.field} value={number.value} disabled={frozen} onChange={(value) => onNumber(number, value)} />}
                <Select label={`${plot.label} 모양`} className="ci-select" value={look?.view ?? plot.view} options={VIEWS} onChange={(view) => onPlotLook(plot.label, { view })} />
                <Select label={`${plot.label} 굵기`} className="ci-select" value={widthStep(look?.width ?? DEFAULT_WIDTH)} options={WIDTHS} onChange={(width) => onPlotLook(plot.label, { width })} />
                {remove(plot.label, "선")}
              </div>
            );
          })}
          {onAdd && <button type="button" className="btn btn-sm btn-ghost ci-add" disabled={frozen} onClick={onAdd}>＋ 선 추가</button>}
        </section>
      )}
      {shapes("표시", marks, "neutral")}
      {shapes("채움", fills, "signed")}
      {plots.length + fills.length > 0 && (
        <div className="ci-group">
          <div className="ci-place">
            <span>그리는 자리</span>
            <Select label="그리는 자리" className="ci-select" value={place} options={PLACES} onChange={onPlace} />
          </div>
        </div>
      )}
    </>
  );
}
