import { create } from "zustand";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { useScreenerStore } from "../../stores/screener";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import {
  clampMinuteOfDay,
  countUnreadAlerts,
  createScreenerEntryRecord,
  diffScreenerRuns,
  isInQuietHours,
  mergeAlertHistory,
  parseAlertHistory,
  parseAlertSettings,
} from "./alertDomain";
import {
  ALERT_HISTORY_STORAGE_KEY,
  ALERT_SETTINGS_STORAGE_KEY,
  type AlertRecord,
  DEFAULT_PHONE_ALERTS_SETTINGS,
  type PhoneAlertsSettings,
  type QuietHoursConfig,
} from "./types";

function defaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadAlertHistory(storage: Pick<Storage, "getItem"> | null = defaultStorage()): AlertRecord[] {
  if (storage === null) return [];
  try {
    const raw = storage.getItem(ALERT_HISTORY_STORAGE_KEY);
    if (raw === null) return [];
    return parseAlertHistory(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveAlertHistory(
  records: readonly AlertRecord[],
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(ALERT_HISTORY_STORAGE_KEY, JSON.stringify(records));
  } catch {
    return;
  }
}

export function loadAlertSettings(storage: Pick<Storage, "getItem"> | null = defaultStorage()): PhoneAlertsSettings {
  if (storage === null) return DEFAULT_PHONE_ALERTS_SETTINGS;
  try {
    const raw = storage.getItem(ALERT_SETTINGS_STORAGE_KEY);
    if (raw === null) return DEFAULT_PHONE_ALERTS_SETTINGS;
    return parseAlertSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_PHONE_ALERTS_SETTINGS;
  }
}

export function saveAlertSettings(
  settings: PhoneAlertsSettings,
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(ALERT_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    return;
  }
}

export interface RecordScreenerEntriesParams {
  readonly screenId: string;
  readonly screenName: string;
  readonly enteredRows: readonly ScreenerRow[];
  readonly nowMs?: number;
}

export interface PhoneAlertsState {
  readonly records: readonly AlertRecord[];
  readonly quietHours: QuietHoursConfig;
  readonly disabledScreenIds: readonly string[];
  hydrateFromStorage(storage?: Pick<Storage, "getItem"> | null): void;
  recordScreenerEntries(params: RecordScreenerEntriesParams): readonly AlertRecord[];
  markRead(alertId: string): void;
  markAllRead(): void;
  clearHistory(): void;
  setScreenRuleEnabled(screenId: string, enabled: boolean): void;
  setQuietHours(patch: Partial<QuietHoursConfig>): void;
}

function syncShellUnread(records: readonly AlertRecord[]): void {
  usePhoneShellStore.getState().setUnreadAlerts(countUnreadAlerts(records));
}

const initialRecords = loadAlertHistory();
const initialSettings = loadAlertSettings();
syncShellUnread(initialRecords);

export const usePhoneAlertsStore = create<PhoneAlertsState>()((set, get) => ({
  records: initialRecords,
  quietHours: initialSettings.quietHours,
  disabledScreenIds: initialSettings.disabledScreenIds,

  hydrateFromStorage: (storage = defaultStorage()) => {
    const records = loadAlertHistory(storage);
    const settings = loadAlertSettings(storage);
    set({
      records,
      quietHours: settings.quietHours,
      disabledScreenIds: settings.disabledScreenIds,
    });
    syncShellUnread(records);
  },

  recordScreenerEntries: ({ screenId, screenName, enteredRows, nowMs }) => {
    if (enteredRows.length === 0) return [];
    const current = get();
    if (current.disabledScreenIds.includes(screenId)) return [];

    const triggeredAtMs = nowMs ?? serverNow(useServerClock.getState().serverTimeOrigin);
    const quiet = isInQuietHours(triggeredAtMs, current.quietHours);
    const incoming = enteredRows.map((row) =>
      createScreenerEntryRecord({
        screenId,
        screenName,
        row,
        triggeredAtMs,
        quiet,
      }),
    );
    const merged = mergeAlertHistory(current.records, incoming);
    set({ records: merged });
    saveAlertHistory(merged);
    syncShellUnread(merged);
    return incoming;
  },

  markRead: (alertId) => {
    const current = get().records;
    const target = current.find((record) => record.id === alertId);
    if (!target || target.read) return;
    const next = current.map((record) => (record.id === alertId ? { ...record, read: true } : record));
    set({ records: next });
    saveAlertHistory(next);
    syncShellUnread(next);
  },

  markAllRead: () => {
    const current = get().records;
    if (countUnreadAlerts(current) === 0) return;
    const next = current.map((record) => (record.read ? record : { ...record, read: true }));
    set({ records: next });
    saveAlertHistory(next);
    syncShellUnread(next);
  },

  clearHistory: () => {
    set({ records: [] });
    saveAlertHistory([]);
    syncShellUnread([]);
  },

  setScreenRuleEnabled: (screenId, enabled) => {
    const trimmed = screenId.trim();
    if (trimmed.length === 0) return;
    const current = get();
    const currentlyDisabled = current.disabledScreenIds.includes(trimmed);
    if (enabled && !currentlyDisabled) return;
    if (!enabled && currentlyDisabled) return;
    const disabledScreenIds = enabled
      ? current.disabledScreenIds.filter((id) => id !== trimmed)
      : [...current.disabledScreenIds, trimmed];
    set({ disabledScreenIds });
    saveAlertSettings({ quietHours: current.quietHours, disabledScreenIds });
  },

  setQuietHours: (patch) => {
    const current = get();
    const quietHours: QuietHoursConfig = {
      enabled: patch.enabled ?? current.quietHours.enabled,
      startMinute:
        patch.startMinute !== undefined
          ? clampMinuteOfDay(patch.startMinute, current.quietHours.startMinute)
          : current.quietHours.startMinute,
      endMinute:
        patch.endMinute !== undefined
          ? clampMinuteOfDay(patch.endMinute, current.quietHours.endMinute)
          : current.quietHours.endMinute,
    };
    set({ quietHours });
    saveAlertSettings({ quietHours, disabledScreenIds: current.disabledScreenIds });
  },
}));

let activeObserverRefs = 0;
let stopActiveObserver: (() => void) | null = null;

function createScreenerEntryObserver(): () => void {
  let previousRuns = useScreenerStore.getState().runs;

  const unsubscribeScreener = useScreenerStore.subscribe((state) => {
    if (state.runs === previousRuns) return;
    const diffs = diffScreenerRuns(previousRuns, state.runs);
    previousRuns = state.runs;
    if (diffs.length === 0) return;
    const store = usePhoneAlertsStore.getState();
    for (const diff of diffs) {
      store.recordScreenerEntries({
        screenId: diff.screenId,
        screenName: diff.screenName,
        enteredRows: diff.enteredRows,
      });
    }
  });

  const onStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === ALERT_HISTORY_STORAGE_KEY ||
      event.key === ALERT_SETTINGS_STORAGE_KEY
    ) {
      usePhoneAlertsStore.getState().hydrateFromStorage();
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }

  return () => {
    unsubscribeScreener();
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function startScreenerEntryObserver(): () => void {
  if (activeObserverRefs === 0) {
    stopActiveObserver = createScreenerEntryObserver();
  }
  activeObserverRefs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeObserverRefs = Math.max(0, activeObserverRefs - 1);
    if (activeObserverRefs === 0 && stopActiveObserver !== null) {
      stopActiveObserver();
      stopActiveObserver = null;
    }
  };
}
