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

export interface ServerCalendarState {
  closedDays: readonly string[];
  openOverrides: readonly string[];
}

export const useServerCalendarStore = create<ServerCalendarState>()(() => ({
  closedDays: [],
  openOverrides: [],
}));

const DATE_LIST_ITEM = /^\d{8}$/;

function validDateList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && DATE_LIST_ITEM.test(item));
}

export function extractServerCalendar(body: unknown): ServerCalendarState | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const candidate = body as Partial<Record<keyof ServerMode, unknown>>;
  if (candidate.mode !== "public" && candidate.mode !== "local") return null;
  const closedDays = validDateList(candidate.closedDays);
  const openOverrides = validDateList(candidate.openOverrides);
  if (closedDays === undefined && openOverrides === undefined) return null;
  return {
    closedDays: closedDays ?? [],
    openOverrides: openOverrides ?? [],
  };
}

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
