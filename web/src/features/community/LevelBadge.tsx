import { clampLevel, levelTier } from "./levelModel";
import "./levelBadge.css";

export interface LevelBadgeProps {
  readonly level?: number | null;
  readonly isOperator?: boolean;
}

export function LevelBadge({ level, isOperator = false }: LevelBadgeProps) {
  if (isOperator || level === null || level === undefined || !Number.isFinite(level) || level < 1) {
    return null;
  }
  const clamped = clampLevel(level);
  return (
    <span className="lv-pill num" data-level-tier={levelTier(clamped)} data-testid="level-badge">
      Lv.{clamped}
    </span>
  );
}
