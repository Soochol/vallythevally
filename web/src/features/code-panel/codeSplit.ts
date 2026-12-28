import type { CSSProperties } from "react";

export const CODE_SPLIT_MIN = { main: 360, panel: 440 } as const;

export type CodeSplitStyle = CSSProperties & {
  readonly "--code-chart-share": number;
  readonly "--code-main-min": string;
  readonly "--code-panel-min": string;
};

export const codeSplitStyle = (share: number): CodeSplitStyle => ({
  "--code-chart-share": share,
  "--code-main-min": `${CODE_SPLIT_MIN.main}px`,
  "--code-panel-min": `${CODE_SPLIT_MIN.panel}px`,
});
