import { create } from "zustand";
import type { EtfStockNews } from "../api/generated/EtfStockNews";
import type { EtfStockNewsItem } from "../api/generated/EtfStockNewsItem";
import { deviceStorage } from "../lib/deviceStorage";

export const ETF_ALERTS_STORAGE_KEY = "vally.etfAlerts";
export const MAX_ETF_ALERT_STOCKS = 50;
export const MANY_FUNDS = 3;
const MAX_ETF_RINGS = 30;
const CLAIM_LOCK = "vally.etfAlerts.claim";

export const ETF_ALERT_KINDS = ["added", "removed", "many-buying", "many-selling"] as const;
export type EtfAlertKind = (typeof ETF_ALERT_KINDS)[number];
export const DEFAULT_ETF_ALERT_KINDS: readonly EtfAlertKind[] = ["added", "removed"];

export interface EtfAlertRule {
  readonly code: string;
  readonly name: string;
  readonly kinds: readonly EtfAlertKind[];
  readonly seenThrough: string | null;
}

export interface EtfAlertRing {
  readonly id: string;
  readonly day: string;
  readonly code: string;
  readonly name: string;
  readonly kind: EtfAlertKind;
  readonly fundCount: number;
  readonly fundName: string | null;
  readonly seen: boolean;
}

export interface EtfAlerts {
  readonly rules: readonly EtfAlertRule[];
  readonly rings: readonly EtfAlertRing[];
}

const NO_ALERTS: EtfAlerts = { rules: [], rings: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isKind = (value: unknown): value is EtfAlertKind => ETF_ALERT_KINDS.some((kind) => kind === value);

function parseRule(raw: unknown): EtfAlertRule | null {
  if (!isRecord(raw) || typeof raw.code !== "string" || typeof raw.name !== "string" || !Array.isArray(raw.kinds)) return null;
  const kinds = raw.kinds.filter(isKind);
  return kinds.length === 0 ? null : { code: raw.code, name: raw.name, kinds, seenThrough: isDay(raw.seenThrough) ? raw.seenThrough : null };
}

function parseRing(raw: unknown): EtfAlertRing | null {
  if (!isRecord(raw)) return null;
  const { id, day, code, name, kind, fundCount, fundName, seen } = raw;
  if (typeof id !== "string" || !isDay(day) || typeof code !== "string" || typeof name !== "string" || !isKind(kind) || typeof fundCount !== "number") return null;
  return { id, day, code, name, kind, fundCount, fundName: typeof fundName === "string" ? fundName : null, seen: seen === true };
}

export function parseEtfAlerts(text: string | null): EtfAlerts {
  if (text === null) return NO_ALERTS;
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw)) return NO_ALERTS;
    const listOf = <T>(value: unknown, parse: (entry: unknown) => T | null): T[] => (Array.isArray(value) ? value.map(parse).filter((entry) => entry !== null) : []);
    return { rules: listOf(raw.rules, parseRule), rings: listOf(raw.rings, parseRing) };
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
  const { rules, rings } = readStored();
  const known = rules.find((rule) => rule.code === code);
  if (kinds.length === 0) return save({ rules: rules.filter((rule) => rule.code !== code), rings }) ? "saved" : "not-saved";
  if (known === undefined && rules.length >= MAX_ETF_ALERT_STOCKS) return "full";
  const next: EtfAlertRule = { code, name, kinds, seenThrough: known?.seenThrough ?? null };
  return save({ rules: known === undefined ? [...rules, next] : rules.map((rule) => (rule.code === code ? next : rule)), rings }) ? "saved" : "not-saved";
}

export const isUnseenRing = (ring: EtfAlertRing): boolean => !ring.seen;

export function markEtfRingsSeen(): void {
  if (!useEtfAlertsStore.getState().rings.some(isUnseenRing)) return;
  const { rules, rings } = readStored();
  save({ rules, rings: rings.map((ring) => ({ ...ring, seen: true })) });
}

export function removeEtfRing(id: string): void {
  const { rules, rings } = readStored();
  save({ rules, rings: rings.filter((ring) => ring.id !== id) });
}

function fundsBehind(item: EtfStockNewsItem, kind: EtfAlertKind): { readonly count: number; readonly name: string | null } | null {
  const named = kind === "added" ? item.addedFunds : kind === "removed" ? item.removedFunds : null;
  if (named !== null) return named.length === 0 ? null : { count: named.length, name: named.length === 1 ? named[0]! : null };
  const count = kind === "many-buying" ? item.buyingEtfCount : item.sellingEtfCount;
  return count < MANY_FUNDS ? null : { count, name: null };
}

export function ringsFrom(rules: readonly EtfAlertRule[], news: EtfStockNews): EtfAlertRing[] {
  return rules.flatMap((rule) => {
    const { seenThrough } = rule;
    if (seenThrough === null) return [];
    return news.items
      .filter((item) => item.code === rule.code && item.day > seenThrough)
      .flatMap((item) =>
        rule.kinds.flatMap((kind): EtfAlertRing[] => {
          const funds = fundsBehind(item, kind);
          return funds === null ? [] : [{ id: `${item.day}/${item.code}/${kind}`, day: item.day, code: item.code, name: rule.name, kind, fundCount: funds.count, fundName: funds.name, seen: false }];
        }),
      );
  });
}

function claimStored(askedCodes: ReadonlySet<string>, news: EtfStockNews): readonly EtfAlertRing[] {
  const { latestDay } = news;
  if (latestDay === null) return [];
  const { rules, rings } = readStored();
  const asked = rules.filter((rule) => askedCodes.has(rule.code));
  const fresh = ringsFrom(asked, news);
  const caughtUp = rules.map((rule) => (askedCodes.has(rule.code) && (rule.seenThrough === null || rule.seenThrough < latestDay) ? { ...rule, seenThrough: latestDay } : rule));
  const kept = [...fresh, ...rings].toSorted((a, b) => b.day.localeCompare(a.day)).slice(0, MAX_ETF_RINGS);
  return save({ rules: caughtUp, rings: kept }) ? fresh : [];
}

export async function claimEtfNews(askedCodes: ReadonlySet<string>, news: EtfStockNews): Promise<readonly EtfAlertRing[]> {
  if (typeof navigator === "undefined" || !navigator.locks) return claimStored(askedCodes, news);
  return navigator.locks.request(CLAIM_LOCK, () => claimStored(askedCodes, news));
}

export function earliestSeen(rules: readonly EtfAlertRule[]): string | null {
  const days = rules.map((rule) => rule.seenThrough).filter((day) => day !== null);
  return days.length === 0 ? null : days.reduce((first, day) => (day < first ? day : first));
}
