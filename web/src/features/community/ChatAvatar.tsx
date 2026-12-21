import { useMemo } from "react";
import { buildChatAvatarSpec } from "./chatAvatar";

export interface ChatAvatarProps {
  readonly accountId: string | null;
  readonly isOperator?: boolean;
  readonly size?: "sm" | "md";
}

export function ChatAvatar({ accountId, isOperator = false, size = "md" }: ChatAvatarProps) {
  const spec = useMemo(() => buildChatAvatarSpec(accountId, isOperator), [accountId, isOperator]);

  return (
    <span
      className="ch-av"
      data-avatar-kind={spec.kind}
      data-avatar-tone={spec.kind === "account" ? spec.palette : undefined}
      data-size={size}
      aria-hidden="true"
    >
      <svg viewBox="12 12 40 40">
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
      </svg>
    </span>
  );
}
