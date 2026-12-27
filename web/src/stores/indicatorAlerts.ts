import { create } from "zustand";
import type { Period } from "../api/generated/Period";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { wallNow } from "../api/serverClock";
import { deviceStorage } from "../lib/deviceStorage";

export const INDICATOR_ALERTS_STORAGE_KEY = "vally.indicatorAlerts";
export const VISIBLE_INDICATOR_ALERTS_LOCK = "vally.indicatorAlerts.visible";
export const CLAIM_KEPT_MS = 6 * 60 * 60_000;
export const HIDDEN_TAB_WAIT_MS = 400;
const MAX_INDICATOR_RINGS = 50;
const RINGS_KEPT_WHEN_FULL = 10;
const CLAIM_KEPT_WHEN_FULL_MS = 5 * 60_000;
const CLAIM_LOCK = "vally.indicatorAlerts.claim";

export interface NamedIndicatorHit {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly period: Period;
  readonly indicator: string;
  readonly label: string;
  readonly t: number;
}

export interface IndicatorRing {
  readonly id: string;
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly period: Period;
  readonly label: string;
  readonly atMs: number;
  readonly seen: boolean;
}

type Claim = readonly [key: string, atMs: number];

interface Stored {
  readonly rings: readonly IndicatorRing[];
  readonly claims: readonly Claim[];
}

const NOTHING: Stored = { rings: [], claims: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseRing(raw: unknown): IndicatorRing | null {
  if (!isRecord(raw)) return null;
  const { id, symbol, name, period, label, atMs, seen } = raw;
  if (typeof id !== "string" || typeof symbol !== "string" || typeof name !== "string" || typeof period !== "string" || typeof label !== "string" || typeof atMs !== "number") return null;
  return { id, symbol, name, period: period as Period, label, atMs, seen: seen === true };
}

const parseClaim = (raw: unknown): Claim | null => (Array.isArray(raw) && typeof raw[0] === "string" && typeof raw[1] === "number" ? [raw[0], raw[1]] : null);

export function parseIndicatorAlerts(text: string | null): Stored {
  if (text === null) return NOTHING;
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw)) return NOTHING;
    const listOf = <T>(value: unknown, parse: (entry: unknown) => T | null): T[] => (Array.isArray(value) ? value.map(parse).filter((entry) => entry !== null) : []);
    return { rings: listOf(raw.rings, parseRing), claims: listOf(raw.claims, parseClaim) };
  } catch {
    return NOTHING;
  }
}

const readStored = (): Stored => parseIndicatorAlerts(deviceStorage()?.getItem(INDICATOR_ALERTS_STORAGE_KEY) ?? null);

export interface IndicatorAlertsState {
  readonly rings: readonly IndicatorRing[];
  readonly unannounced: readonly IndicatorRing[];
}

let held = readStored();
let unsaved = false;

export const useIndicatorAlertsStore = create<IndicatorAlertsState>()(() => ({ rings: held.rings, unannounced: [] }));

const current = (): Stored => (unsaved || deviceStorage() === null ? held : readStored());

function written(next: Stored): boolean {
  const storage = deviceStorage();
  if (storage === null) return false;
  try {
    storage.setItem(INDICATOR_ALERTS_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

const shrunk = ({ rings, claims }: Stored): Stored => ({
  rings: rings.slice(0, RINGS_KEPT_WHEN_FULL),
  claims: claims.filter(([, claimedAtMs]) => wallNow() - claimedAtMs < CLAIM_KEPT_WHEN_FULL_MS),
});

function save(next: Stored): void {
  const saved = [next, shrunk(next)].find(written);
  held = saved ?? next;
  unsaved = saved === undefined;
}

export function followIndicatorAlertsInOtherTabs(): () => void {
  const follow = () => {
    held = readStored();
    useIndicatorAlertsStore.setState({ rings: held.rings });
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === INDICATOR_ALERTS_STORAGE_KEY || event.key === null) follow();
  };
  follow();
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

function claimStored(hits: readonly NamedIndicatorHit[]): void {
  const stored = current();
  const atMs = wallNow();
  const claims = stored.claims.filter(([, claimedAtMs]) => atMs - claimedAtMs < CLAIM_KEPT_MS);
  const claimed = new Set(claims.map(([key]) => key));
  const fresh: IndicatorRing[] = [];
  for (const { symbol, name, period, indicator, label, t } of hits) {
    const id = JSON.stringify([symbol, period, indicator, label, t]);
    if (claimed.has(id)) continue;
    claimed.add(id);
    claims.push([id, atMs]);
    fresh.push({ id, symbol, name, period, label, atMs, seen: false });
  }
  if (fresh.length === 0) return;
  save({ rings: [...fresh, ...stored.rings].slice(0, MAX_INDICATOR_RINGS), claims });
  useIndicatorAlertsStore.setState(({ unannounced }) => ({ rings: held.rings, unannounced: [...unannounced, ...fresh] }));
}

async function visibleTabWaits(): Promise<boolean> {
  if (document.visibilityState !== "hidden") return false;
  const { held: locks } = await navigator.locks.query();
  return locks?.some((lock) => lock.name === VISIBLE_INDICATOR_ALERTS_LOCK) === true;
}

export async function claimIndicatorHits(hits: readonly NamedIndicatorHit[]): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks) return claimStored(hits);
  if (await visibleTabWaits()) await new Promise((resolve) => setTimeout(resolve, HIDDEN_TAB_WAIT_MS));
  await navigator.locks.request(CLAIM_LOCK, () => claimStored(hits));
}

export function takeUnannouncedRings(): readonly IndicatorRing[] {
  const { unannounced } = useIndicatorAlertsStore.getState();
  if (unannounced.length > 0) useIndicatorAlertsStore.setState({ unannounced: [] });
  return unannounced;
}

function changeRings(update: (rings: readonly IndicatorRing[]) => readonly IndicatorRing[]): void {
  const stored = current();
  save({ ...stored, rings: update(stored.rings) });
  useIndicatorAlertsStore.setState({ rings: held.rings });
}

export function markIndicatorRingsSeen(ids?: ReadonlySet<string>): void {
  const picked = (ring: IndicatorRing): boolean => !ring.seen && (ids === undefined || ids.has(ring.id));
  if (!useIndicatorAlertsStore.getState().rings.some(picked)) return;
  changeRings((rings) => rings.map((ring) => (picked(ring) ? { ...ring, seen: true } : ring)));
}

export const removeIndicatorRing = (id: string): void => changeRings((rings) => rings.filter((ring) => ring.id !== id));
