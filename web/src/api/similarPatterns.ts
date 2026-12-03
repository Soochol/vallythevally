import type { PatternSimilarRequest } from "./generated/PatternSimilarRequest";
import type { PatternSimilarResponse } from "./generated/PatternSimilarResponse";
import type { SimilarPattern } from "./generated/SimilarPattern";
import type { SimilarPatternInput } from "./generated/SimilarPatternInput";
import type { SimilarPatternSummary } from "./generated/SimilarPatternSummary";
import { deleteJson, getJson, putJson, sendJson } from "./http";

const patternPath = (id: string) => `/api/setup/similar-patterns/${encodeURIComponent(id)}`;

export const searchSimilarPatterns = (req: PatternSimilarRequest, signal?: AbortSignal) =>
  sendJson<PatternSimilarResponse>("POST", "/api/patterns/similar", JSON.stringify(req), { signal });

export const fetchSimilarPatterns = (signal?: AbortSignal) =>
  getJson<SimilarPatternSummary[]>("/api/setup/similar-patterns", signal);

export const fetchSimilarPattern = (id: string, signal?: AbortSignal) =>
  getJson<SimilarPattern>(patternPath(id), signal);

export const saveSimilarPattern = (input: SimilarPatternInput) =>
  putJson<SimilarPattern>(patternPath(input.id), input);

export const deleteSimilarPattern = (id: string) =>
  deleteJson(patternPath(id));
