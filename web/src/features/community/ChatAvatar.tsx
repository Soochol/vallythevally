import { useMemo } from "react";
import { BrandStrands } from "../brand";
import { buildChatAvatarSpec } from "./chatAvatar";
import { buildVolumeRingBars, clampLevel, levelTier } from "./levelModel";
import "./levelBadge.css";

const ACCOUNT_DISC_RADIUS = 19;
const OPERATOR_DISC_RADIUS = 27;
const OPERATOR_SYMBOL_PLACE = "translate(32 32) scale(0.32) translate(-60 -60)";

export type ChatAvatarSize = "sm" | "md" | "post" | "menu";
export type ChatAvatarEdge = "overlay" | "surface" | "bg";

export interface ChatAvatarProps {
  readonly accountId: string | null;
  readonly isOperator?: boolean;
  readonly level?: number | null;
  readonly showLevelPill?: boolean;
  readonly size?: ChatAvatarSize;
  readonly edge?: ChatAvatarEdge;
}

export function ChatAvatar({
  accountId,
  isOperator = false,
  level = null,
  showLevelPill = false,
  size = "md",
  edge = "overlay",
}: ChatAvatarProps) {
  const spec = useMemo(() => buildChatAvatarSpec(accountId, isOperator), [accountId, isOperator]);
  const activeLevel =
    spec.kind === "account" && level !== null && Number.isFinite(level) && level >= 1
      ? clampLevel(level)
      : null;
  const tier = activeLevel !== null ? levelTier(activeLevel) : undefined;
  const bars = useMemo(
    () => (activeLevel !== null && accountId !== null ? buildVolumeRingBars(accountId, activeLevel) : null),
    [accountId, activeLevel],
  );

  return (
    <span
      className="ch-av"
      data-avatar-kind={spec.kind}
      data-avatar-tone={spec.kind === "account" ? spec.palette : undefined}
      data-level-tier={tier}
      data-size={size}
      data-edge={edge}
      aria-hidden="true"
    >
      <svg viewBox="0 0 64 64">
        <circle className="ch-av-bg" cx="32" cy="32" r={spec.kind === "operator" ? OPERATOR_DISC_RADIUS : ACCOUNT_DISC_RADIUS} />
        {spec.kind === "operator" ? (
          <BrandStrands transform={OPERATOR_SYMBOL_PLACE} />
        ) : (
          spec.candles.map((candle, index) => (
            <g key={index}>
              <path
                className="ch-av-fg"
                strokeWidth="1.2"
                d={`M${candle.x} ${candle.wickTop}V${candle.wickBottom}`}
              />
              <rect
                className="ch-av-fg"
                stroke="none"
                x={candle.x - 2}
                y={candle.bodyTop}
                width="4"
                height={candle.bodyHeight}
                rx="0.8"
              />
            </g>
          ))
        )}
        {bars !== null &&
          bars.map((bar, index) => (
            <path
              key={index}
              className="ch-av-bar"
              data-off={bar.lit ? undefined : "true"}
              d={`M${bar.x1} ${bar.y1}L${bar.x2} ${bar.y2}`}
            />
          ))}
      </svg>
      {showLevelPill && activeLevel !== null && tier !== undefined && (
        <span className="lv-pill num" data-level-tier={tier}>
          {activeLevel}
        </span>
      )}
    </span>
  );
}
