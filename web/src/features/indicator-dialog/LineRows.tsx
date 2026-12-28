import { colorLine, editablePartsOf, indicatorCssColor, partColor, setPartColor, shownColor, type IndicatorColor } from "../../chart/indicators/kinds";
import { hasLineLooks } from "../../chart/indicators/lineLook";
import { LineStyleButton } from "../chart-settings/LineStyleButton";
import { indicatorQuickColors } from "../color/quickColors";
import { Switch } from "../ui/Switch";
import { draftSpecShape, type Draft } from "./indicatorForm";
import { lineRowsOf, mainLookOf, paintAllLines, paintLine, paintMain, startColorsOf, switchLine, type LinePaint, type MainLook } from "./lineRows";

interface LineRowsProps {
  readonly draft: Draft;
  readonly chartBg: string;
  readonly startBase: IndicatorColor;
  readonly onPeek: (draft: Draft | null) => void;
  readonly onChange: (draft: Draft) => void;
}

const COLOR_SUFFIX = / 색$/;

export function LineRows(props: LineRowsProps) {
  return (
    <div role="group" aria-label="선" className="ind-form-lines">
      {hasLineLooks(props.draft.form.kind) ? <LineSwitches {...props} /> : <MainLine {...props} />}
    </div>
  );
}

function LookButton({ label, look, start, chartBg, painter, onPeek, onChange }: Omit<LineRowsProps, "draft" | "startBase"> & {
  readonly label: string;
  readonly look: MainLook;
  readonly start?: IndicatorColor;
  readonly painter: (patch: Partial<LinePaint>) => Draft;
}) {
  return (
    <LineStyleButton<IndicatorColor>
      label={label}
      line={look}
      css={look.color === null ? "currentColor" : indicatorCssColor(look.color, chartBg)}
      quick={indicatorQuickColors(start)}
      onPeek={(patch) => onPeek(patch && painter(patch))}
      onChange={(patch) => onChange(painter(patch))}
    />
  );
}

function LineSwitches({ draft, startBase, ...rest }: LineRowsProps) {
  const spec = draftSpecShape(draft.form);
  const start = startColorsOf(draft, startBase);
  const rows = lineRowsOf(draft);
  const painted = rows.flatMap((row) => (row.on && row.paint ? [row.paint] : []));
  return (
    <>
      {rows.map((row) => (
        <div key={row.label} className="ind-form-line">
          <Switch
            label={row.label}
            checked={row.on}
            disabled={row.locked}
            title={row.locked ? "선은 하나 이상 켜 두어야 합니다" : undefined}
            className="ind-form-switch"
            onChange={(on) => rest.onChange(switchLine(draft, row, on))}
          />
          {row.on && row.paint && <LookButton {...rest} label={row.label} look={row.paint} start={partColor(spec, start, row.parts[0])} painter={(patch) => paintLine(draft, row, patch)} />}
        </div>
      ))}
      {painted[0] && painted.length > 1 && (
        <div className="ind-form-line" data-all="">
          <span>모두 한 번에</span>
          <LookButton {...rest} label="모든 선" look={painted[0]} painter={(patch) => paintAllLines(draft, patch)} />
        </div>
      )}
    </>
  );
}

function MainLine({ draft, startBase, ...rest }: LineRowsProps) {
  const spec = draftSpecShape(draft.form);
  const start = startColorsOf(draft, startBase);
  const main = mainLookOf(draft);
  return (
    <>
      {main && (
        <div className="ind-form-line">
          <span>선</span>
          <LookButton {...rest} label="선" look={main} start={colorLine(spec) === null ? undefined : shownColor(spec, start)} painter={(patch) => paintMain(draft, patch)} />
        </div>
      )}
      {editablePartsOf(spec).map((part) => {
        const label = part.label.replace(COLOR_SUFFIX, "");
        return (
          <div key={part.id} className="ind-form-line">
            <span>{label}</span>
            <LookButton
              {...rest}
              label={label}
              look={{ color: partColor(spec, draft.colors, part.id) }}
              start={partColor(spec, start, part.id)}
              painter={({ color }) => (color === undefined ? draft : { ...draft, colors: setPartColor(spec, draft.colors, part.id, color) })}
            />
          </div>
        );
      })}
    </>
  );
}
