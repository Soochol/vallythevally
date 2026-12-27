import { type CSSProperties, useRef } from "react";
import { adjustCodePanelLayout, DEFAULT_CODE_PANEL_LAYOUT, useCodePanelLayout } from "../../persist/codePanelLayout";
import { useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";
import { CodeStage } from "../workspace/CodeStage";
import { CodePanel } from "./CodePanel";
import { SplitHandle } from "./SplitHandle";
import "./codeSplit.css";

const MIN_CHART_WIDTH = 360;
const MIN_PANEL_WIDTH = 440;

type SplitStyle = CSSProperties & { readonly "--code-chart-share": number };

export function CodeSplit({ staged, railShown }: { staged: boolean; railShown: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const chartShare = useCodePanelLayout((s) => s.chartShare);
  const opened = useCustomIndicatorPanel((s) => s.target !== null);
  const stage = staged && opened;

  const widths = () => {
    const [chart, panel] = [root.current?.querySelector("[data-code-stage]"), root.current?.querySelector(".code-sheet")];
    return chart && panel ? { chart: chart.getBoundingClientRect().width, panel: panel.getBoundingClientRect().width } : null;
  };
  const total = () => {
    const now = widths();
    return now ? now.chart + now.panel : 0;
  };

  return (
    <div ref={root} className="code-split phone:hidden" data-staged={stage || undefined} data-rail={railShown || undefined} style={{ "--code-chart-share": chartShare } as SplitStyle}>
      {stage && <CodeStage />}
      {stage && (
        <SplitHandle
          label="차트와 코드 경계"
          value={chartShare * 100}
          grows="right"
          measure={() => {
            const now = widths();
            return now && { size: now.chart, min: MIN_CHART_WIDTH, max: Math.max(MIN_CHART_WIDTH, now.chart + now.panel - MIN_PANEL_WIDTH) };
          }}
          onSize={(size) => adjustCodePanelLayout({ chartShare: size / total() })}
          onReset={() => adjustCodePanelLayout({ chartShare: DEFAULT_CODE_PANEL_LAYOUT.chartShare })}
        />
      )}
      <CodePanel />
    </div>
  );
}
