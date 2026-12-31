import { type IndicatorColor, indicatorCssColor, isTradeBar, KINDS } from "../../chart/indicators/kinds";
import { type CandleColors, SIGN_BASES, type SignBasis, type SignPatch, signRowsOf, signStartOf, withSign } from "../../chart/indicators/signLook";
import { LineStyleButton } from "../chart-settings/LineStyleButton";
import { indicatorQuickColors } from "../color/quickColors";
import { Segmented } from "../ui/Segmented";
import { TextButton } from "../ui/WindowRows";
import { draftSpecShape, type Draft } from "./indicatorForm";

const basisLabel = (basis: SignBasis, name: string): string => {
  switch (basis) {
    case "price":
      return "가격 등락";
    case "change":
      return `${name} 증감`;
    case "single":
      return "한 색";
  }
};

export function SignRows({ draft, candle, chartBg, onPeek, onChange }: {
  readonly draft: Draft;
  readonly candle: CandleColors | undefined;
  readonly chartBg: string;
  readonly onPeek: (draft: Draft | null) => void;
  readonly onChange: (draft: Draft) => void;
}) {
  const { kind } = draft.form;
  const basis = draft.sign?.basis ?? "price";
  const rows = signRowsOf(draftSpecShape(draft.form), basis);
  if (rows.length === 0) return null;
  const patched = (patch: SignPatch): Draft => ({ ...draft, sign: withSign(draft.sign, patch) });
  return (
    <div role="group" aria-label="막대 색" className="ind-form-lines ind-form-signs">
      {isTradeBar(kind) && (
        <Segmented
          label="색을 나누는 기준"
          mode="pressed"
          variant="plain"
          options={SIGN_BASES.map((value) => ({ value, label: basisLabel(value, KINDS[kind].label) }))}
          value={basis}
          onChange={(next) => onChange(patched({ basis: next === "price" ? undefined : next }))}
        />
      )}
      {rows.map(({ side, label }) => {
        const start = signStartOf(kind, side, candle);
        const color = draft.sign?.[side] ?? start;
        const painted = (next: IndicatorColor | undefined) => patched({ [side]: next === start ? undefined : next });
        return (
          <div key={side} className="ind-form-line">
            <span>{label}</span>
            <LineStyleButton<IndicatorColor>
              label={label}
              line={{ color }}
              css={indicatorCssColor(color, chartBg)}
              quick={indicatorQuickColors(start)}
              onPeek={(patch) => onPeek(patch && painted(patch.color))}
              onChange={(patch) => onChange(painted(patch.color))}
            />
          </div>
        );
      })}
      {draft.sign && <TextButton className="ind-form-sign-reset" onClick={() => onChange({ ...draft, sign: undefined })}>되돌리기</TextButton>}
    </div>
  );
}
