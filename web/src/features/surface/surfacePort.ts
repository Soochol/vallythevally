import { useSyncExternalStore } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { PriceScale } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { SymbolTarget } from "../../stores/layout";

export interface PhoneChartSnapshot {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly scale: PriceScale;
  readonly drawingEditable: boolean;
}

export interface PhoneChartAdapter {
  readonly snapshot: PhoneChartSnapshot;
  setPeriod(period: Period): void;
  setScale(scale: PriceScale): void;
  openIndicators(): void;
}

export interface PhoneSurfaceAdapter {
  openStock(target: SymbolTarget): void;
  openScreener(): void;
  closeScreener(): void;
}

let activeSurface: PhoneSurfaceAdapter | null = null;
let activeChart: PhoneChartAdapter | null = null;
let chartSnapshot: PhoneChartSnapshot | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeSurfacePort(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerPhoneSurface(adapter: PhoneSurfaceAdapter | null): () => void {
  activeSurface = adapter;
  emit();
  return () => {
    if (activeSurface === adapter) {
      activeSurface = null;
      emit();
    }
  };
}

export function registerPhoneChart(adapter: PhoneChartAdapter | null): () => void {
  activeChart = adapter;
  chartSnapshot = adapter?.snapshot ?? null;
  emit();
  return () => {
    if (activeChart === adapter) {
      activeChart = null;
      chartSnapshot = null;
      emit();
    }
  };
}

export function getPhoneSurface(): PhoneSurfaceAdapter | null {
  return activeSurface;
}

export function getPhoneChart(): PhoneChartAdapter | null {
  return activeChart;
}

export function isPhoneSurface(): boolean {
  return activeSurface !== null;
}

export function useIsPhoneSurface(): boolean {
  return useSyncExternalStore(
    subscribeSurfacePort,
    () => activeSurface !== null,
    () => false,
  );
}

export function usePhoneChartSnapshot(): PhoneChartSnapshot | null {
  return useSyncExternalStore(
    subscribeSurfacePort,
    () => chartSnapshot,
    () => null,
  );
}
