import { create } from "zustand";
import { isValidTradingHours, type TradingHours, type TradingHoursByDate } from "../lib/marketSession";
import type { ServerMode } from "./generated/ServerMode";
import type { ServerModeKind } from "./generated/ServerModeKind";
import type { VisitorAccess } from "./generated/contract/VisitorAccess";

export const SERVER_MODE_PATH = "/api/server-mode";

export interface ServerModePayload {
  kind: ServerModeKind;
  marketClosedToday: boolean | null;
  visitorAccess: VisitorAccess;
}

type ServerModeStore = ServerModePayload;

export const useServerModeStore = create<ServerModeStore>()(() => ({
  kind: "local",
  marketClosedToday: null,
  visitorAccess: "closed",
}));

export interface ServerCalendarState {
  closedDays: readonly string[];
  openOverrides: readonly string[];
  tradingHours: TradingHoursByDate;
}

export const useServerCalendarStore = create<ServerCalendarState>()(() => ({
  closedDays: [],
  openOverrides: [],
  tradingHours: {},
}));

const DATE_LIST_ITEM = /^\d{8}$/;

function validDateList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && DATE_LIST_ITEM.test(item));
}

function validTradingHours(value: unknown): TradingHoursByDate | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: Record<string, TradingHours> = {};
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const date = Reflect.get(item, "date");
    const openMinute = Reflect.get(item, "openMinute");
    const closeMinute = Reflect.get(item, "closeMinute");
    if (typeof date !== "string" || !DATE_LIST_ITEM.test(date)) continue;
    if (typeof openMinute !== "number" || typeof closeMinute !== "number") continue;
    if (!isValidTradingHours(openMinute, closeMinute)) continue;
    parsed[date] = { openMinute, closeMinute };
  }
  return parsed;
}

export function extractServerCalendar(body: unknown): ServerCalendarState | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const candidate = body as Partial<Record<keyof ServerMode, unknown>>;
  if (candidate.mode !== "public" && candidate.mode !== "local") return null;
  const closedDays = validDateList(candidate.closedDays);
  const openOverrides = validDateList(candidate.openOverrides);
  const tradingHours = validTradingHours(candidate.tradingHours);
  if (closedDays === undefined && openOverrides === undefined && tradingHours === undefined) return null;
  return {
    closedDays: closedDays ?? [],
    openOverrides: openOverrides ?? [],
    tradingHours: tradingHours ?? {},
  };
}

export const isPublicMode = (): boolean => useServerModeStore.getState().kind === "public";

export const usePublicMode = (): boolean => useServerModeStore((s) => s.kind === "public");

function visitorAccessOf(value: unknown): VisitorAccess {
  return value === "charts" || value === "realtime" ? value : "closed";
}

export function tryParseServerModePayload(body: unknown): ServerModePayload | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const candidate = body as Partial<Record<keyof ServerMode, unknown>>;
  if (candidate.mode !== "public" && candidate.mode !== "local") return null;
  const closed = candidate.marketClosedToday;
  if (closed !== undefined && closed !== null && typeof closed !== "boolean") return null;
  return {
    kind: candidate.mode,
    marketClosedToday: typeof closed === "boolean" ? closed : null,
    visitorAccess: visitorAccessOf(candidate.visitorAccess),
  };
}

export function parseServerModePayload(body: unknown): ServerModePayload {
  return tryParseServerModePayload(body) ?? { kind: "local", marketClosedToday: null, visitorAccess: "closed" };
}

export function parseServerMode(body: unknown): ServerModeKind {
  return parseServerModePayload(body).kind;
}
