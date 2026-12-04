import type { InvestorPeriod } from "../../api/generated/InvestorPeriod";
import type { InvestorPreset } from "../../api/generated/InvestorPreset";
import type { InvestorView } from "../../api/generated/InvestorView";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { DEFAULT_INVESTOR_VIEW, useLayoutStore } from "../../stores/layout";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { MarketSymbolName } from "../market-window/MarketHead";
import { UnlinkedEmptyState, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { EmptyState } from "../overlay/State";
import "./investors.css";

const UNITS: readonly { readonly value: InvestorViewUnit; readonly label: string }[] = [
  { value: "eok", label: "억" },
  { value: "million", label: "백만" },
  { value: "shares", label: "주" },
];

const PRESETS: readonly { readonly value: InvestorPreset; readonly label: string }[] = [
  { value: "auto", label: "자동" },
  { value: "summary", label: "요약" },
  { value: "major", label: "주요" },
  { value: "all", label: "전체" },
];

const PERIODS: readonly { readonly value: InvestorPeriod; readonly label: string }[] = [
  { value: "d5", label: "5일" },
  { value: "d20", label: "20일" },
  { value: "d60", label: "60일" },
];

function useInvestorView(id: WindowId): readonly [InvestorView, (patch: Partial<InvestorView>) => void] {
  const stored = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "investors" ? win.view : undefined;
  });
  const view = stored ?? DEFAULT_INVESTOR_VIEW;
  const update = (patch: Partial<InvestorView>) => {
    useLayoutStore.getState().setInvestorsView(id, { ...view, ...patch });
  };
  return [view, update];
}

export function InvestorsWindow({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  const symbolName = useSymbolInfo(code).data?.name ?? null;
  const [view, updateView] = useInvestorView(id);

  const controls = (
    <div className="inv-controls">
      <div className="inv-seg" role="group" aria-label="단위">
        {UNITS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="inv-seg-btn"
            aria-pressed={view.unit === option.value}
            data-investor-unit={option.value}
            onClick={() => updateView({ unit: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="inv-seg" role="group" aria-label="열 구성">
        {PRESETS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="inv-seg-btn"
            aria-pressed={view.preset === option.value}
            data-investor-preset={option.value}
            onClick={() => updateView({ preset: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="inv-seg" role="group" aria-label="누적 기간">
        {PERIODS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="inv-seg-btn"
            aria-pressed={view.period === option.value}
            data-investor-period={option.value}
            onClick={() => updateView({ period: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div
      className="mw-frame inv"
      data-testid="investors-window"
      data-investors-window=""
      data-symbol={code ?? ""}
      data-unit={view.unit}
      data-preset={view.preset}
      data-period={view.period}
    >
      <div className="mw-head inv-head">
        {code !== null && !isIndexCode(code) ? (
          <MarketSymbolName windowId={id} code={code} />
        ) : (
          <InlineSymbolInput
            windowId={id}
            code={code}
            name={symbolName}
            placeholder="종목 미선택"
            className="mw-head-name"
            testId="market-symbol-name"
          />
        )}
        {controls}
      </div>
      {code === null ? (
        <UnlinkedEmptyState id={id} />
      ) : isIndexCode(code) ? (
        <div className="mw-gate" data-testid="investors-index-empty">
          <EmptyState title="지수에는 투자자별 자료가 없습니다" />
        </div>
      ) : (
        <div className="mw-gate" data-testid="investors-placeholder">
          <EmptyState title="일별 투자자 자료가 없습니다" />
        </div>
      )}
    </div>
  );
}
