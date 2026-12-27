import type { ScriptIndicatorAnalysis } from "../../../../wasm/script/script";

export interface PinePairInfo {
  readonly ours: string;
  readonly params: readonly string[];
  readonly differs: string | null;
}

export interface PineContext {
  analyze(source: string): ScriptIndicatorAnalysis;
  readonly takenNames?: ReadonlySet<string>;
  readonly takenLabels?: ReadonlySet<string>;
  readonly takenAlerts?: ReadonlySet<string>;
}

export interface PineConversion {
  readonly source: string;
  readonly fits: boolean;
  readonly title: string | null;
  readonly overlay: boolean | null;
  readonly movedLines: number;
  readonly differingLines: number;
  readonly refusedLines: number;
}
