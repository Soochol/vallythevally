import type { Strategy } from "./generated/Strategy";
import type { StrategyInput } from "./generated/StrategyInput";
import type { StrategySummary } from "./generated/StrategySummary";
import { deleteJson, getJson, putJson } from "./http";

const strategyPath = (id: string) => `/api/strategies/${encodeURIComponent(id)}`;

export const fetchStrategies = (signal?: AbortSignal) => getJson<StrategySummary[]>("/api/strategies", signal);
export const fetchStrategy = (id: string, signal?: AbortSignal) => getJson<Strategy>(strategyPath(id), signal);
export const saveStrategy = (input: StrategyInput) => putJson<Strategy>(strategyPath(input.id), input);
export const deleteStrategy = (id: string) => deleteJson(strategyPath(id));
