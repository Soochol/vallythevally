import { useEffect, useMemo } from "react";
import type { Screen } from "../../api/generated/Screen";
import { codeStamp, type CustomContext, hasCustomConditions, type Hold, isCustomCondition, screenHold } from "../../lib/customCondition";
import { indicatorOverlongNow } from "../../lib/customDefiner";
import { ensureCustomIndicators, useCustomIndicators } from "../../stores/customIndicators";
import { useIndicatorFollow } from "./indicatorFollow";

const FOLLOWING: Hold = { kind: "waiting", message: "지표를 따라 조건식을 고치는 중입니다." };

export const currentCustomContext = (): CustomContext => ({ shelf: useCustomIndicators.getState(), overlong: indicatorOverlongNow });

export function useCustomContext(wanted = true): CustomContext {
  const shelf = useCustomIndicators();
  useEffect(() => {
    if (wanted) void ensureCustomIndicators();
  }, [wanted]);
  return useMemo(() => ({ shelf, overlong: indicatorOverlongNow }), [shelf]);
}

export function useScreenHold(screen: Screen | null): { readonly hold: Hold | null; readonly stamp: string } {
  const custom = screen !== null && hasCustomConditions(screen);
  const { shelf } = useCustomContext(custom);
  const following = useIndicatorFollow((state) => screen !== null && screen.conditions.some((condition) => isCustomCondition(condition) && state.pending[condition.indicatorId] !== undefined));
  return useMemo(() => {
    if (!screen || !custom) return { hold: null, stamp: "" };
    return { hold: following ? FOLLOWING : screenHold(screen, shelf), stamp: codeStamp(screen, shelf) };
  }, [screen, custom, following, shelf]);
}
