import type { ConsensusAxisKey, ConsensusAxisPoint, PhoneDirection } from "./types";

const DEFAULT_AXES: readonly { readonly key: ConsensusAxisKey; readonly label: string }[] = [
  { key: "whale", label: "고래" },
  { key: "program", label: "프로그램" },
  { key: "broker", label: "외국계 창구" },
  { key: "etf", label: "ETF" },
  { key: "pressure", label: "체결 압력" },
];

const DIRECTION_LABEL: Readonly<Record<PhoneDirection, string>> = {
  up: "매수 우위",
  down: "매도 우위",
  flat: "중립",
};

const clampOpacity = (direction: PhoneDirection, strength: number): number => {
  if (!Number.isFinite(strength)) return direction === "flat" ? 0.35 : 0.6;
  const clamped = Math.max(0, Math.min(1, strength));
  if (direction === "flat") return 0.35 + clamped * 0.2;
  return 0.4 + clamped * 0.6;
};

export function normalizeConsensusAxes(axes: readonly ConsensusAxisPoint[]): readonly ConsensusAxisPoint[] {
  const byKey = new Map<ConsensusAxisKey, ConsensusAxisPoint>();
  for (const axis of axes) byKey.set(axis.key, axis);
  return DEFAULT_AXES.map((slot) => {
    const found = byKey.get(slot.key);
    if (!found) {
      return { key: slot.key, label: slot.label, direction: "flat", strength: 0 };
    }
    return {
      key: found.key,
      label: found.label || slot.label,
      direction: found.direction,
      strength: Number.isFinite(found.strength) ? Math.max(0, Math.min(1, found.strength)) : 0,
    };
  });
}

export function summarizeConsensusAxes(axes: readonly ConsensusAxisPoint[]): string {
  const normalized = normalizeConsensusAxes(axes);
  const up = normalized.filter((axis) => axis.direction === "up").length;
  const down = normalized.filter((axis) => axis.direction === "down").length;
  const detail = normalized.map((axis) => `${axis.label} ${DIRECTION_LABEL[axis.direction]}`).join(", ");
  return `합의 5점 매수 ${up} · 매도 ${down} (${detail})`;
}

export interface ConsensusDotsProps {
  readonly axes: readonly ConsensusAxisPoint[];
  readonly label?: string;
  readonly className?: string;
}

export function ConsensusDots({ axes, label, className = "" }: ConsensusDotsProps) {
  const normalized = normalizeConsensusAxes(axes);
  const summary = label ?? summarizeConsensusAxes(normalized);

  return (
    <span
      role="img"
      aria-label={summary}
      title={summary}
      className={className ? `phone-consensus ${className}` : "phone-consensus"}
    >
      {normalized.map((axis) => (
        <span
          key={axis.key}
          aria-hidden="true"
          data-axis={axis.key}
          data-direction={axis.direction}
          style={{ opacity: Number(clampOpacity(axis.direction, axis.strength).toFixed(2)) }}
          className="phone-consensus-dot"
        />
      ))}
    </span>
  );
}
