import { create } from "zustand";
import type { ServerMode } from "../api/generated/ServerMode";
import type { ServerModeKind } from "../api/generated/ServerModeKind";

export const SERVER_MODE_PATH = "/api/server-mode";

export interface ServerModePayload {
  kind: ServerModeKind;
  marketClosedToday: boolean;
}

interface ServerModeStore {
  kind: ServerModeKind;
  marketClosedToday: boolean;
  marketClosedDay: string | null;
}

export const useServerModeStore = create<ServerModeStore>()(() => ({
  kind: "local",
  marketClosedToday: false,
  marketClosedDay: null,
}));

export const isPublicMode = (): boolean => useServerModeStore.getState().kind === "public";

export const usePublicMode = (): boolean => useServerModeStore((s) => s.kind === "public");

export function parseServerModePayload(body: unknown): ServerModePayload {
  if (typeof body !== "object" || body === null) {
    return { kind: "local", marketClosedToday: false };
  }
  const candidate = body as Partial<ServerMode>;
  return {
    kind: candidate.mode === "public" ? "public" : "local",
    marketClosedToday: candidate.marketClosedToday === true,
  };
}

export function parseServerMode(body: unknown): ServerModeKind {
  return parseServerModePayload(body).kind;
}
