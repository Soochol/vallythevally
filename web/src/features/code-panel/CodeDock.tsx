import { type ReactNode, type RefObject, useRef } from "react";
import { adjustCodePanelLayout, DEFAULT_CODE_PANEL_LAYOUT, useCodePanelLayout } from "../../persist/codePanelLayout";
import { useCodePanel } from "../../stores/codePanel";
import { useLayoutStore } from "../../stores/layout";
import { CodeStage } from "../workspace/CodeStage";
import { CodePanel } from "../custom-indicator/CodePanel";
import { SplitHandle } from "../custom-indicator/SplitHandle";
import { CodeSheet } from "./CodeSheet";
import { CODE_SPLIT_MIN, codeSplitStyle } from "./codeSplit";
import "./codeDock.css";

function CodeBoundary({ label, split, main }: { label: string; split: RefObject<HTMLDivElement | null>; main: string }) {
  const chartShare = useCodePanelLayout((s) => s.chartShare);
  const widths = () => {
    const [left, panel] = [split.current?.querySelector(main), split.current?.querySelector(".code-sheet")];
    return left && panel ? { left: left.getBoundingClientRect().width, panel: panel.getBoundingClientRect().width } : null;
  };
  const total = () => {
    const now = widths();
    return now ? now.left + now.panel : 0;
  };

  return (
    <SplitHandle
      label={label}
      value={chartShare * 100}
      grows="right"
      measure={() => {
        const now = widths();
        return now && now.left + now.panel >= CODE_SPLIT_MIN.main + CODE_SPLIT_MIN.panel ? { size: now.left, min: CODE_SPLIT_MIN.main, max: Math.max(CODE_SPLIT_MIN.main, now.left + now.panel - CODE_SPLIT_MIN.panel) } : null;
      }}
      onSize={(size) => adjustCodePanelLayout({ chartShare: size / total() })}
      onReset={() => adjustCodePanelLayout({ chartShare: DEFAULT_CODE_PANEL_LAYOUT.chartShare })}
    />
  );
}

function CodeSplit({ split, staged, children }: { split: RefObject<HTMLDivElement | null>; staged?: boolean; children: ReactNode }) {
  const chartShare = useCodePanelLayout((s) => s.chartShare);
  return (
    <div ref={split} className="code-split phone:hidden" data-staged={staged || undefined} style={codeSplitStyle(chartShare)}>
      {children}
    </div>
  );
}

function StrategyDock() {
  const split = useRef<HTMLDivElement>(null);
  return (
    <CodeSplit split={split}>
      <div className="code-page-gap" />
      <CodeBoundary label="결과와 코드 경계" split={split} main=".code-page-gap" />
      <CodeSheet label="전략 코드 판" />
    </CodeSplit>
  );
}

function IndicatorDock({ staged }: { staged: boolean }) {
  const split = useRef<HTMLDivElement>(null);
  const opened = useCodePanel((s) => s.target !== null);
  const stage = staged && opened;
  const beside = useCodePanel((s) => (s.target && s.target.kind !== "strategy" ? s.target.beside : null));
  const besideKind = useLayoutStore((s) => s.layout.windows.find((window) => window.id === beside)?.kind);
  return (
    <CodeSplit split={split} staged={stage}>
      {stage && <CodeStage />}
      {stage && <CodeBoundary label={besideKind === "screener" ? "조건검색과 코드 경계" : "차트와 코드 경계"} split={split} main="[data-code-stage]" />}
      <CodePanel />
    </CodeSplit>
  );
}

export function CodeDock({ staged }: { staged: boolean }) {
  const strategy = useCodePanel((s) => s.target?.kind === "strategy");
  return strategy ? <StrategyDock /> : <IndicatorDock staged={staged} />;
}
