import { useMemo } from "react";
import { buildChatAvatarSpec } from "./chatAvatar";
import { buildVolumeRingBars, clampLevel, levelTier } from "./levelModel";
import "./levelBadge.css";

export type ChatAvatarSize = "sm" | "md" | "post" | "card" | "menu";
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
        <circle className="ch-av-bg" cx="32" cy="32" r="19" />
        {spec.kind === "operator" ? (
          <text
            className="ch-av-fg ch-av-op-text"
            stroke="none"
            x="32"
            y="36.5"
            textAnchor="middle"
          >
            tk
          </text>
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
