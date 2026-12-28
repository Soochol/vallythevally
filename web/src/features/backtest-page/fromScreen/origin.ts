import type { LeftOutCondition } from "../../../api/generated/LeftOutCondition";
import type { StrategyOrigin } from "../../../api/generated/StrategyOrigin";

export interface StrategyDoc {
  source: string;
  origin?: StrategyOrigin;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isLeftOut = (value: unknown): value is LeftOutCondition => isRecord(value) && (value.condition === null || typeof value.condition === "number") && typeof value.reason === "string";

export function parseOrigin(value: unknown): StrategyOrigin | undefined {
  if (!isRecord(value)) return undefined;
  const { screenId, name, fingerprint, source, leftOut } = value;
  if (typeof screenId !== "string" || typeof name !== "string" || typeof fingerprint !== "string" || typeof source !== "string" || !Array.isArray(leftOut) || !leftOut.every(isLeftOut)) return undefined;
  return { screenId, name, fingerprint, source, leftOut };
}

export const sameOrigin = (one: StrategyOrigin | undefined, other: StrategyOrigin | undefined) => JSON.stringify(parseOrigin(one)) === JSON.stringify(parseOrigin(other));

export const sameDoc = (one: StrategyDoc, other: StrategyDoc) => one.source === other.source && sameOrigin(one.origin, other.origin);

export const screenName = (name: string) => name || "이름 없음";

export const leftOutText = ({ condition, reason }: LeftOutCondition) => (condition === null ? reason : `${condition}번 조건: ${reason}`);
