import type { RefObject } from "react";
import { coloredByValue, paintColor, savedPlotDash } from "../../chart/indicators/custom";
import { defaultPlotColor } from "../../chart/indicators/customResolve";
import { indicatorCssColor, isIndicatorColor, type IndicatorColor } from "../../chart/indicators/kinds";
import { lineWidthStep } from "../../chart/indicators/lineLook";
import { readChartBackgroundHex } from "../../chart/theme";
import { isHexColor } from "../../lib/colors";
import { useThemeMode } from "../../persist/useThemeMode";
import type { ScriptIndicator } from "../../wasm/script/script";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { LineLookPanel, LinePart } from "../chart-settings/LineLookPanel";
import { indicatorQuickColors } from "../color/quickColors";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { DropChoice } from "../overlay/SettingsDrop";
import { Switch } from "../ui/Switch";
import { TextButton } from "../ui/WindowRows";
import type { PlotLook } from "./types";

const VIEWS = [{ value: "line", label: "선" }, { value: "bar", label: "막대" }, { value: "area", label: "면" }] as const;
const DEFAULT_WIDTH = 1;

type View = (typeof VIEWS)[number]["value"];

export interface DrawnItem {
  readonly kind: "선" | "표시" | "채움" | "배경" | "봉 색" | "숫자";
  readonly label: string;
  readonly at: number;
  readonly view: View;
  readonly firstColor: IndicatorColor;
  readonly ownColor?: IndicatorColor;
  follow(view: View): string | null;
}

interface Placed {
  readonly label: string;
  readonly at: { readonly line: number; readonly endLine: number };
}

type Drawn = Pick<ScriptIndicator, "plots" | "marks" | "fills" | "paints" | "numbers">;

export function drawnOn({ plots, marks, fills, paints, numbers }: Drawn, line: number): DrawnItem[] {
  const here = ({ at }: Pick<Placed, "at">) => at.line <= line && line <= at.endLine;
  const shape = (kind: DrawnItem["kind"], follow: string) => ({ label, at }: Placed): DrawnItem => ({ kind, label, at: at.line, view: "line", firstColor: defaultPlotColor(0), follow: () => follow });
  return [
    ...plots.flatMap((plot, slot): DrawnItem[] => (here(plot) ? [{
      kind: "선",
      label: plot.label,
      at: plot.at.line,
      view: plot.view,
      firstColor: defaultPlotColor(slot),
      follow: (view) => (plot.colored ? "상승 색 따르기" : !coloredByValue(plot, view) ? null : plot.tone === "candle" ? "봉 색 따르기" : "오름·내림 색 따르기"),
    }] : [])),
    ...marks.filter(here).map(shape("표시", "글자 색 따르기")),
    ...fills.filter(here).map(shape("채움", "오름·내림 색 따르기")),
    ...paints.filter(here).map((paint): DrawnItem => {
      const own = paintColor(paints, paint);
      return { ...shape(paint.kind === "background" ? "배경" : "봉 색", "처음 색으로")(paint), firstColor: own, ownColor: own };
    }),
    ...numbers.filter(here).map(shape("숫자", "글자 색 따르기")),
  ];
}

const shownView = (view: string | null | undefined, fallback: View): View => VIEWS.find((one) => one.value === view)?.value ?? fallback;

interface LineToolsProps {
  readonly item: DrawnItem;
  readonly look: PlotLook | undefined;
  readonly removable: boolean;
  onLook(patch: Partial<PlotLook>): void;
  onRemove(): void;
}

function LineTools({ item, look, removable, onLook, onRemove }: LineToolsProps) {
  const { kind, label } = item;
  const hidden = look?.view === "hidden";
  const view = shownView(look?.view, item.view);
  const chosen = isIndicatorColor(look?.color) ? look.color : null;
  const color = chosen ?? item.ownColor ?? null;
  const follow = item.follow(view);
  const offersColor = item.ownColor === undefined && (follow !== null || chosen === null);
  const stroked = kind === "선" && !hidden && view !== "bar";
  const chartBg = useThemeMode() && isHexColor(color) ? readChartBackgroundHex() : "";
  return (
    <div role="group" aria-label={`${label} ${kind}`}>
      <LineLookPanel<IndicatorColor>
        label={label}
        color={hidden ? null : color}
        css={color === null ? "" : indicatorCssColor(color, chartBg)}
        width={stroked ? lineWidthStep(look?.width ?? DEFAULT_WIDTH) : undefined}
        dash={stroked ? savedPlotDash(look) ?? "solid" : undefined}
        quick={indicatorQuickColors(item.firstColor)}
        aside={<Switch ariaLabel={`${label} 보이기`} checked={!hidden} onChange={(shown) => onLook({ view: shown ? null : "hidden" })} />}
        foot={<TextButton aria-label={`${label} ${kind} 지우기`} title={removable ? undefined : "그릴 것이 하나면 지울 수 없습니다"} disabled={!removable} onClick={onRemove}>지우기</TextButton>}
        onChange={(patch) => onLook(patch.color !== undefined && patch.color === item.ownColor ? { ...patch, color: null } : patch)}
      >
        {!hidden && kind === "선" && (
          <LinePart name="그리기">
            <DropChoice<View> label={`${label} 그리기`} options={VIEWS} value={view} onChange={(next) => onLook({ view: next })} />
          </LinePart>
        )}
        {!hidden && offersColor && (
          <TextButton className="ci-follow" onClick={() => onLook({ color: chosen === null ? item.firstColor : null })}>{chosen === null ? "한 가지 색 고르기" : follow}</TextButton>
        )}
      </LineLookPanel>
    </div>
  );
}

export interface LineLookPopoverProps {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly items: readonly DrawnItem[];
  readonly plots: readonly PlotLook[];
  readonly removable: boolean;
  onLook(label: string, patch: Partial<PlotLook>): void;
  onRemove(label: string): void;
  onClose(): void;
}

export function LineLookPopover({ anchor, items, plots, removable, onLook, onRemove, onClose }: LineLookPopoverProps) {
  return (
    <Popover
      anchor={anchor}
      solid
      placement="bottom"
      minTop={belowTopbar}
      releasesClick={(target) => anchor.current?.contains(target) === true}
      role="dialog"
      aria-label={`${items.map((item) => item.label).join(", ")} 색과 모양`}
      data-drop=""
      data-bud=""
      onClose={onClose}
    >
      <PopoverFrame>
        {items.map((item) => (
          <LineTools
            key={`${item.kind}:${item.label}`}
            item={item}
            look={plots.find((one) => one.label === item.label)}
            removable={removable}
            onLook={(patch) => onLook(item.label, patch)}
            onRemove={() => onRemove(item.label)}
          />
        ))}
      </PopoverFrame>
    </Popover>
  );
}
