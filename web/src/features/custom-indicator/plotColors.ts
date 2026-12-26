import { INDICATOR_COLORS } from "../../chart/indicators/kinds";

const CYCLE: readonly string[] = INDICATOR_COLORS.slice(0, 8);

export const nextColor = (color: string | null): string => CYCLE[(CYCLE.indexOf(color ?? "") + 1) % CYCLE.length]!;
