import { type ReactNode, useMemo } from "react";
import { type StrategyCaret, StrategyCodeContext, type StrategyCodeHost } from "../../lib/strategyCodeHost";
import { useCodePanelLayout } from "../../persist/codePanelLayout";
import { useCodePanel } from "../../stores/codePanel";
import { useCodeSheet } from "../../stores/customIndicatorStage";
import { loadScreenPart } from "../shell/screenPart";
import { codeSplitStyle } from "./codeSplit";
import "./besideCode.css";

const openStrategyCode = (caret?: StrategyCaret) => {
  loadScreenPart(() => import("./requestCode")).then((module) => module.requestCode({ from: "backtest", caret }), () => undefined);
};
const closeStrategyCode = () => useCodePanel.getState().close();

export function BesideCodeStage({ label, children }: { label: string; children: ReactNode }) {
  const request = useCodePanel((s) => (s.target?.kind === "strategy" ? s.target : null));
  const sheet = useCodeSheet((s) => s.element);
  const share = useCodePanelLayout((s) => s.chartShare);
  const host = useMemo<StrategyCodeHost>(
    () => ({ shown: request !== null, sheet, request, open: openStrategyCode, close: closeStrategyCode }),
    [request, sheet],
  );
  return (
    <StrategyCodeContext.Provider value={host}>
      <main aria-label={label} className="page-stage" data-beside-code={host.shown || undefined} style={host.shown ? codeSplitStyle(share) : undefined}>
        {children}
      </main>
    </StrategyCodeContext.Provider>
  );
}
