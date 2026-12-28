import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { StrategyRun } from "../../api/generated/StrategyRun";
import { parseOrigin, type StrategyDoc } from "./fromScreen/origin";

export const MAX_NAME_CHARS = 40;
export const DEFAULT_NAME = "내 전략";
const OPENED_KEY = "vally.backtest.opened";

export interface Opened extends StrategyDoc {
  id: string;
  revision: number;
}

const NAME = /^\s*strategy\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/m;

export function clampName(name: string): string {
  const trimmed = name.trim();
  const clipped = Array.from(trimmed).slice(0, MAX_NAME_CHARS).join("").trim();
  return clipped === "" ? DEFAULT_NAME : clipped;
}

export function nameOf(source: string): string {
  const match = NAME.exec(source);
  return clampName(match?.[1] ?? match?.[2] ?? "");
}

export function setName(source: string, name: string): string {
  const quoted = `"${clampName(name.replace(/["'\\]/g, ""))}"`;
  const match = NAME.exec(source);
  if (!match) return `strategy(${quoted})\n${source}`;
  const literalStart = match.index + match[0].indexOf(match[1] !== undefined ? `"` : "'");
  return source.slice(0, literalStart) + quoted + source.slice(match.index + match[0].length);
}

export function copyName(name: string): string {
  const suffix = " 사본";
  return clampName(Array.from(name).slice(0, MAX_NAME_CHARS - Array.from(suffix).length).join("") + suffix);
}

export function runOf(result: BacktestResult, ranAt: number): StrategyRun {
  const { cagr, maxDrawdown, sharpe } = result.metrics;
  return { cagr, maxDrawdown, sharpe, trades: result.tradeCount, generation: result.generation, ranAt };
}

export const nextRevision = (stored: number, now: number = Date.now()): number => Math.max(stored + 1, now);

export function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function readOpened(): Opened | null {
  try {
    const raw = localStorage.getItem(OPENED_KEY);
    if (raw === null) return null;
    const value = JSON.parse(raw) as Partial<Opened>;
    if (typeof value.id !== "string" || typeof value.revision !== "number" || typeof value.source !== "string") return null;
    const origin = parseOrigin(value.origin);
    return { id: value.id, revision: value.revision, source: value.source, ...(origin && { origin }) };
  } catch {
    return null;
  }
}

export function writeOpened(opened: Opened | null) {
  try {
    if (opened === null) localStorage.removeItem(OPENED_KEY);
    else localStorage.setItem(OPENED_KEY, JSON.stringify(opened));
  } catch {
    return;
  }
}
