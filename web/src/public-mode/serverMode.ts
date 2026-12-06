import { create } from "zustand";
import type { ServerMode } from "../api/generated/ServerMode";
import type { ServerModeKind } from "../api/generated/ServerModeKind";

export const SERVER_MODE_PATH = "/api/server-mode";

export interface ServerModePayload {
  kind: ServerModeKind;
  marketClosedToday: boolean | null;
}

interface ServerModeStore {
  kind: ServerModeKind;
  marketClosedToday: boolean | null;
}

export const useServerModeStore = create<ServerModeStore>()(() => ({
  kind: "local",
  marketClosedToday: null,
}));

export const isPublicMode = (): boolean => useServerModeStore.getState().kind === "public";

export const usePublicMode = (): boolean => useServerModeStore((s) => s.kind === "public");

export function tryParseServerModePayload(body: unknown): ServerModePayload | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const candidate = body as Partial<Record<keyof ServerMode, unknown>>;
  if (candidate.mode !== "public" && candidate.mode !== "local") return null;
  const closed = candidate.marketClosedToday;
  if (closed !== undefined && closed !== null && typeof closed !== "boolean") return null;
  return {
    kind: candidate.mode,
    marketClosedToday: typeof closed === "boolean" ? closed : null,
  };
}

export function parseServerModePayload(body: unknown): ServerModePayload {
  return tryParseServerModePayload(body) ?? { kind: "local", marketClosedToday: null };
}

export function parseServerMode(body: unknown): ServerModeKind {
  return parseServerModePayload(body).kind;
}
