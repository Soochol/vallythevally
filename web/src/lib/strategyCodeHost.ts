import { createContext, useContext } from "react";

export type StrategyCaret = "keep" | { readonly line: number; readonly col: number };

export interface StrategyCodeHost {
  readonly shown: boolean;
  readonly sheet: HTMLElement | null;
  readonly request: { readonly caret?: StrategyCaret } | null;
  open(caret?: StrategyCaret): void;
  close(): void;
}

const NO_STRATEGY_CODE: StrategyCodeHost = { shown: false, sheet: null, request: null, open: () => {}, close: () => {} };

export const StrategyCodeContext = createContext<StrategyCodeHost>(NO_STRATEGY_CODE);

export const useStrategyCode = (): StrategyCodeHost => useContext(StrategyCodeContext);
