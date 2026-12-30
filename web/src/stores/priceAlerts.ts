import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { serverNow, useServerClock } from "../api/serverClock";
import { deviceStorage } from "../lib/deviceStorage";

export const PRICE_ALERTS_STORAGE_KEY = "vally.priceAlerts";
export const MAX_WAITING_ALERTS = 50;
const MAX_RUNG_ALERTS = 30;
const CLAIM_LOCK = "vally.priceAlerts.claim";

export type AlertSide = "up" | "down";

export interface AlertRing {
  readonly atMs: number;
  readonly price: number;
  readonly seen: boolean;
}

export interface PriceAlert {
  readonly id: string;
  readonly code: SymbolCode;
  readonly name: string;
  readonly price: number;
  readonly side: AlertSide;
  readonly armedAtMs: number;
  readonly leaving: boolean;
  readonly ring: AlertRing | null;
}

export interface RungAlert extends PriceAlert {
  readonly ring: AlertRing;
}

export type AlertRefusal = "same-price" | "already" | "full" | "not-saved";

export const isRung = (alert: PriceAlert): alert is RungAlert => alert.ring !== null;
export const isWaiting = (alert: PriceAlert): boolean => alert.ring === null;
export const isUnseen = (alert: PriceAlert): boolean => alert.ring !== null && !alert.ring.seen;

export const sideFrom = (price: number, last: number): AlertSide | null => (price === last ? null : price > last ? "up" : "down");
export const reaches = ({ side, price }: Pick<PriceAlert, "side" | "price">, traded: number): boolean => (side === "up" ? traded >= price : traded <= price);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isPrice = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

function parseRing(raw: unknown): AlertRing | null {
  if (!isRecord(raw) || !isPrice(raw.price) || !isPrice(raw.atMs)) return null;
  return { atMs: raw.atMs, price: raw.price, seen: raw.seen === true };
}

function parseAlert(raw: unknown): PriceAlert | null {
  if (!isRecord(raw)) return null;
  const { id, code, name, price, side, armedAtMs } = raw;
  if (typeof id !== "string" || typeof code !== "string" || typeof name !== "string" || !isPrice(price) || !isPrice(armedAtMs)) return null;
  if (side !== "up" && side !== "down") return null;
  return { id, code, name, price, side, armedAtMs, leaving: raw.leaving === true, ring: parseRing(raw.ring) };
}

export function parsePriceAlerts(text: string | null): readonly PriceAlert[] {
  if (text === null) return [];
  try {
    const raw: unknown = JSON.parse(text);
    return Array.isArray(raw) ? raw.map(parseAlert).filter((alert) => alert !== null) : [];
  } catch {
    return [];
  }
}

const readStored = (): readonly PriceAlert[] => parsePriceAlerts(deviceStorage()?.getItem(PRICE_ALERTS_STORAGE_KEY) ?? null);

function trimRung(alerts: readonly PriceAlert[]): readonly PriceAlert[] {
  const kept = new Set(alerts.filter(isRung).sort((a, b) => b.ring.atMs - a.ring.atMs).slice(0, MAX_RUNG_ALERTS));
  return alerts.filter((alert) => !isRung(alert) || kept.has(alert));
}

export interface PriceAlertsState {
  readonly alerts: readonly PriceAlert[];
}

export const usePriceAlertsStore = create<PriceAlertsState>()(() => ({ alerts: readStored() }));

let unsaved = false;

const currentAlerts = (): readonly PriceAlert[] => (unsaved || deviceStorage() === null ? usePriceAlertsStore.getState().alerts : readStored());

function change(update: (alerts: readonly PriceAlert[]) => readonly PriceAlert[]): boolean {
  const alerts = trimRung(update(currentAlerts()));
  const storage = deviceStorage();
  try {
    storage?.setItem(PRICE_ALERTS_STORAGE_KEY, JSON.stringify(alerts));
    unsaved = storage === null;
  } catch {
    unsaved = true;
  }
  usePriceAlertsStore.setState({ alerts });
  return !unsaved;
}

const changeOne = (id: string, update: (alert: PriceAlert) => PriceAlert): boolean => change((alerts) => alerts.map((alert) => (alert.id === id ? update(alert) : alert)));

const tradeSecondNowMs = (): number => Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1_000) * 1_000;

export function followPriceAlertsInOtherTabs(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === PRICE_ALERTS_STORAGE_KEY || event.key === null) usePriceAlertsStore.setState({ alerts: readStored() });
  };
  usePriceAlertsStore.setState({ alerts: readStored() });
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function addPriceAlert({ code, name, price, last }: { readonly code: SymbolCode; readonly name: string; readonly price: number; readonly last: number }): AlertRefusal | null {
  const side = sideFrom(price, last);
  if (side === null) return "same-price";
  const waiting = currentAlerts().filter(isWaiting);
  if (waiting.some((alert) => alert.code === code && alert.price === price)) return "already";
  if (waiting.length >= MAX_WAITING_ALERTS) return "full";
  const id = crypto.randomUUID();
  if (change((alerts) => [...alerts, { id, code, name, price, side, armedAtMs: tradeSecondNowMs(), leaving: false, ring: null }])) return null;
  change((alerts) => alerts.filter((alert) => alert.id !== id));
  return "not-saved";
}

export function movePriceAlert(id: string, price: number, last: number): void {
  const side = sideFrom(price, last);
  if (side !== null) changeOne(id, (alert) => ({ ...alert, price, side, armedAtMs: tradeSecondNowMs(), leaving: false, ring: null }));
}

export function rearmPriceAlert(rung: RungAlert, last: number): AlertRefusal | null {
  const waiting = currentAlerts().filter(isWaiting);
  if (waiting.some((alert) => alert.code === rung.code && alert.price === rung.price)) return "already";
  if (waiting.length >= MAX_WAITING_ALERTS) return "full";
  const side = sideFrom(rung.price, last);
  if (changeOne(rung.id, (alert) => ({ ...alert, side: side ?? alert.side, armedAtMs: tradeSecondNowMs(), leaving: side === null, ring: null }))) return null;
  changeOne(rung.id, () => rung);
  return "not-saved";
}

export function armOnLeave(id: string, trade: Omit<AlertRing, "seen">): PriceAlert | null {
  const alert = currentAlerts().find((entry) => entry.id === id);
  if (alert === undefined || !isWaiting(alert) || !alert.leaving || trade.atMs < alert.armedAtMs) return null;
  const side = sideFrom(alert.price, trade.price);
  if (side === null) return null;
  const armed: PriceAlert = { ...alert, side, armedAtMs: trade.atMs, leaving: false };
  changeOne(id, () => armed);
  return armed;
}

export const removePriceAlert = (id: string): boolean => change((alerts) => alerts.filter((alert) => alert.id !== id));

export const markAlertsSeen = (ids?: ReadonlySet<string>): void => {
  if (!usePriceAlertsStore.getState().alerts.some((alert) => isUnseen(alert) && (ids === undefined || ids.has(alert.id)))) return;
  change((alerts) => alerts.map((alert) => (isUnseen(alert) && alert.ring !== null && (ids === undefined || ids.has(alert.id)) ? { ...alert, ring: { ...alert.ring, seen: true } } : alert)));
};

function claimStored(id: string, ring: Omit<AlertRing, "seen">): RungAlert | null {
  const alert = currentAlerts().find((entry) => entry.id === id);
  if (alert === undefined || alert.ring !== null || alert.leaving || !reaches(alert, ring.price) || ring.atMs < alert.armedAtMs) return null;
  const rung: RungAlert = { ...alert, ring: { ...ring, seen: false } };
  changeOne(id, () => rung);
  return rung;
}

export async function claimRing(id: string, ring: Omit<AlertRing, "seen">): Promise<RungAlert | null> {
  if (typeof navigator === "undefined" || !navigator.locks) return claimStored(id, ring);
  return navigator.locks.request(CLAIM_LOCK, () => claimStored(id, ring));
}
