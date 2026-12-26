import { create } from "zustand";
import type { EtfStockNews } from "../api/generated/EtfStockNews";
import type { EtfStockNewsItem } from "../api/generated/EtfStockNewsItem";
import { serverNow, useServerClock } from "../api/serverClock";
import { deviceStorage } from "../lib/deviceStorage";

export const ETF_ALERTS_STORAGE_KEY = "vally.etfAlerts";
export const MAX_ETF_ALERT_STOCKS = 50;
export const MANY_FUNDS = 3;
const MAX_ETF_RINGS = 30;
const KEPT_KEY_DAYS = 90;
const CLAIM_LOCK = "vally.etfAlerts.claim";

export const ETF_ALERT_KINDS = ["added", "removed", "many-buying", "many-selling"] as const;
export type EtfAlertKind = (typeof ETF_ALERT_KINDS)[number];
export const DEFAULT_ETF_ALERT_KINDS: readonly EtfAlertKind[] = ["added", "removed"];

export interface EtfAlertRule {
  readonly code: string;
  readonly name: string;
  readonly kinds: readonly EtfAlertKind[];
  readonly followedSince: string | null;
}

export interface EtfAlertRing {
  readonly id: string;
  readonly day: string;
  readonly code: string;
  readonly name: string;
  readonly kind: EtfAlertKind;
  readonly fundCount: number;
  readonly fundName: string | null;
  readonly rungAtMs: number;
  readonly seen: boolean;
}

export interface EtfAlerts {
  readonly rules: readonly EtfAlertRule[];
  readonly rings: readonly EtfAlertRing[];
  readonly rungKeys: readonly string[];
}

const NO_ALERTS: EtfAlerts = { rules: [], rings: [], rungKeys: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isKind = (value: unknown): value is EtfAlertKind => ETF_ALERT_KINDS.some((kind) => kind === value);

function parseRule(raw: unknown): EtfAlertRule | null {
  if (!isRecord(raw) || typeof raw.code !== "string" || typeof raw.name !== "string" || !Array.isArray(raw.kinds)) return null;
  const kinds = raw.kinds.filter(isKind);
  return kinds.length === 0 ? null : { code: raw.code, name: raw.name, kinds, followedSince: isDay(raw.followedSince) ? raw.followedSince : null };
}

function parseRing(raw: unknown): EtfAlertRing | null {
  if (!isRecord(raw)) return null;
  const { id, day, code, name, kind, fundCount, fundName, rungAtMs, seen } = raw;
  if (typeof id !== "string" || !isDay(day) || typeof code !== "string" || typeof name !== "string" || !isKind(kind) || typeof fundCount !== "number") return null;
  return { id, day, code, name, kind, fundCount, fundName: typeof fundName === "string" ? fundName : null, rungAtMs: typeof rungAtMs === "number" ? rungAtMs : Date.parse(`${day}T00:00:00+09:00`), seen: seen === true };
}

export function parseEtfAlerts(text: string | null): EtfAlerts {
  if (text === null) return NO_ALERTS;
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw)) return NO_ALERTS;
    const listOf = <T>(value: unknown, parse: (entry: unknown) => T | null): T[] => (Array.isArray(value) ? value.map(parse).filter((entry) => entry !== null) : []);
    return { rules: listOf(raw.rules, parseRule), rings: listOf(raw.rings, parseRing), rungKeys: listOf(raw.rungKeys, (key) => (typeof key === "string" ? key : null)) };
  } catch {
    return NO_ALERTS;
  }
}

const readStored = (): EtfAlerts => parseEtfAlerts(deviceStorage()?.getItem(ETF_ALERTS_STORAGE_KEY) ?? null);

export const useEtfAlertsStore = create<EtfAlerts>()(() => readStored());

function save(alerts: EtfAlerts): boolean {
  const storage = deviceStorage();
  if (storage === null) return false;
  try {
    storage.setItem(ETF_ALERTS_STORAGE_KEY, JSON.stringify(alerts));
  } catch {
    return false;
  }
  useEtfAlertsStore.setState(alerts, true);
  return true;
}

export function followEtfAlertsInOtherTabs(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === ETF_ALERTS_STORAGE_KEY || event.key === null) useEtfAlertsStore.setState(readStored(), true);
  };
  useEtfAlertsStore.setState(readStored(), true);
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export type EtfAlertAnswer = "saved" | "full" | "not-saved";

export function setEtfAlertKinds({ code, name }: { readonly code: string; readonly name: string }, kinds: readonly EtfAlertKind[]): EtfAlertAnswer {
  const stored = readStored();
  const { rules } = stored;
  const known = rules.find((rule) => rule.code === code);
  if (kinds.length === 0) return save({ ...stored, rules: rules.filter((rule) => rule.code !== code) }) ? "saved" : "not-saved";
  if (known === undefined && rules.length >= MAX_ETF_ALERT_STOCKS) return "full";
  const onlyFewer = kinds.every((kind) => known?.kinds.includes(kind));
  const next: EtfAlertRule = { code, name, kinds, followedSince: onlyFewer ? (known?.followedSince ?? null) : null };
  return save({ ...stored, rules: known === undefined ? [...rules, next] : rules.map((rule) => (rule.code === code ? next : rule)) }) ? "saved" : "not-saved";
}

export const isUnseenRing = (ring: EtfAlertRing): boolean => !ring.seen;

export function markEtfRingsSeen(ids?: ReadonlySet<string>): void {
  const picked = (ring: EtfAlertRing): boolean => isUnseenRing(ring) && (ids === undefined || ids.has(ring.id));
  if (!useEtfAlertsStore.getState().rings.some(picked)) return;
  const stored = readStored();
  save({ ...stored, rings: stored.rings.map((ring) => (picked(ring) ? { ...ring, seen: true } : ring)) });
}

export function removeEtfRing(id: string): void {
  const stored = readStored();
  save({ ...stored, rings: stored.rings.filter((ring) => ring.id !== id) });
}

interface FreshRing {
  readonly ring: EtfAlertRing;
  readonly keys: readonly string[];
}

function freshRing(rule: EtfAlertRule, item: EtfStockNewsItem, kind: EtfAlertKind, rungKeys: ReadonlySet<string>): FreshRing | null {
  const about = `${item.day}/${item.code}/${kind}`;
  const ringOf = (id: string, fundCount: number, fundName: string | null): EtfAlertRing => ({ id, day: item.day, code: item.code, name: rule.name, kind, fundCount, fundName, rungAtMs: serverNow(useServerClock.getState().serverTimeOrigin), seen: false });
  if (kind === "many-buying" || kind === "many-selling") {
    const count = kind === "many-buying" ? item.buyingEtfCount : item.sellingEtfCount;
    return count < MANY_FUNDS || rungKeys.has(about) ? null : { ring: ringOf(about, count, null), keys: [about] };
  }
  const funds = (kind === "added" ? item.addedFunds : item.removedFunds).filter((fund) => !rungKeys.has(`${about}/${fund}`));
  const [first] = funds;
  if (first === undefined) return null;
  return { ring: ringOf(`${about}/${first}`, funds.length, funds.length === 1 ? first : null), keys: funds.map((fund) => `${about}/${fund}`) };
}

function freshRings(rules: readonly EtfAlertRule[], news: EtfStockNews, rungKeys: ReadonlySet<string>): FreshRing[] {
  return rules.flatMap((rule) => {
    const { followedSince } = rule;
    if (followedSince === null) return [];
    const items = news.items.filter((item) => item.code === rule.code && item.day > followedSince);
    return items.flatMap((item) => rule.kinds.map((kind) => freshRing(rule, item, kind, rungKeys)).filter((ring) => ring !== null));
  });
}

function dayBefore(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function claimStored(askedCodes: ReadonlySet<string>, news: EtfStockNews): readonly EtfAlertRing[] {
  const { latestDay } = news;
  if (latestDay === null) return [];
  const { rules, rings, rungKeys } = readStored();
  const fresh = freshRings(rules.filter((rule) => askedCodes.has(rule.code)), news, new Set(rungKeys));
  const started = rules.map((rule) => (askedCodes.has(rule.code) && rule.followedSince === null ? { ...rule, followedSince: latestDay } : rule));
  const keptFrom = dayBefore(latestDay, KEPT_KEY_DAYS);
  const kept = {
    rules: started,
    rings: [...fresh.map(({ ring }) => ring), ...rings].toSorted((a, b) => b.day.localeCompare(a.day)).slice(0, MAX_ETF_RINGS),
    rungKeys: [...fresh.flatMap(({ keys }) => keys), ...rungKeys].filter((key) => key >= keptFrom),
  };
  return save(kept) ? fresh.map(({ ring }) => ring) : [];
}

export async function claimEtfNews(askedCodes: ReadonlySet<string>, news: EtfStockNews): Promise<readonly EtfAlertRing[]> {
  if (typeof navigator === "undefined" || !navigator.locks) return claimStored(askedCodes, news);
  return navigator.locks.request(CLAIM_LOCK, () => claimStored(askedCodes, news));
}

export function earliestFollowed(rules: readonly EtfAlertRule[]): string | null {
  const days = rules.map((rule) => rule.followedSince).filter((day) => day !== null);
  return days.length === 0 ? null : days.reduce((first, day) => (day < first ? day : first));
}
