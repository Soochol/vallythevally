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

export function parseServerModePayload(body: unknown): ServerModePayload {
  if (typeof body !== "object" || body === null) {
    return { kind: "local", marketClosedToday: null };
  }
  const candidate = body as Partial<ServerMode>;
  return {
    kind: candidate.mode === "public" ? "public" : "local",
    marketClosedToday: typeof candidate.marketClosedToday === "boolean" ? candidate.marketClosedToday : null,
  };
}

export function parseServerMode(body: unknown): ServerModeKind {
  return parseServerModePayload(body).kind;
}
