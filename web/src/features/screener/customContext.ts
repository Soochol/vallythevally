import { useEffect, useMemo } from "react";
import type { Screen } from "../../api/generated/Screen";
import { codeStamp, type CustomContext, hasCustomConditions, type Hold, isCustomCondition, screenHold } from "../../lib/customCondition";
import { judgeCustomNow } from "../../lib/customDefiner";
import { ensureCustomIndicators, followCustomIndicators, useCustomIndicators } from "../../stores/customIndicators";
import { useIndicatorFollow } from "../../stores/indicatorFollow";

const FOLLOWING: Hold = { kind: "waiting", message: "지표를 따라 조건식을 고치는 중입니다." };

export const currentCustomContext = (): CustomContext => ({ shelf: useCustomIndicators.getState(), judge: judgeCustomNow });

export type CustomNeed = "none" | "choices" | "used";

const load: Record<CustomNeed, () => void> = {
  none: () => {},
  choices: () => void ensureCustomIndicators(),
  used: () => void followCustomIndicators(),
};

export function useCustomContext(need: CustomNeed): CustomContext {
  const shelf = useCustomIndicators();
  useEffect(() => load[need](), [need]);
  return useMemo(() => ({ shelf, judge: judgeCustomNow }), [shelf]);
}

export function useScreenHold(screen: Screen | null): { readonly hold: Hold | null; readonly stamp: string } {
  const custom = screen !== null && hasCustomConditions(screen);
  const { shelf } = useCustomContext(custom ? "used" : "none");
  const following = useIndicatorFollow((state) => screen !== null && screen.conditions.some((condition) => isCustomCondition(condition) && state.pending[condition.indicatorId] !== undefined));
  return useMemo(() => {
    if (!screen || !custom) return { hold: null, stamp: "" };
    return { hold: following ? FOLLOWING : screenHold(screen, shelf), stamp: codeStamp(screen, shelf) };
  }, [screen, custom, following, shelf]);
}
