import { useCallback, useRef, useState } from "react";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { createTonePlayer, installSoundPrimer, type TonePlayer, type ToneStep } from "../../lib/sound/tonePlayer";

export interface EntryAlertPrefs {
  readonly sound: boolean;
  readonly browser: boolean;
}

export const DEFAULT_ENTRY_ALERT_PREFS: EntryAlertPrefs = {
  sound: false,
  browser: false,
};

export const ENTRY_ALERT_STORAGE_KEY = "vally:screener-entry-alert";

export const SCREENER_ENTRY_TONES: readonly ToneStep[] = [
  { frequency: 659.25, delaySec: 0, durationSec: 0.065, gain: 0.1, type: "sine" },
  { frequency: 880, delaySec: 0.06, durationSec: 0.095, gain: 0.12, type: "sine" },
];

export type EntryNotificationAccess = NotificationPermission | "unsupported";

export interface EntryNotificationContent {
  readonly title: string;
  readonly body: string;
}

export interface EntryNotificationAdapter {
  readonly permission: NotificationPermission;
  create(title: string, options?: NotificationOptions): void;
}

export interface EntryAlertRuntime {
  readonly player?: Pick<TonePlayer, "play">;
  readonly notification?: EntryNotificationAdapter | null;
  readonly hidden?: boolean;
}

export interface EntryAlertOutcome {
  readonly announcement: string;
  readonly sounded: boolean;
  readonly notified: boolean;
}

export interface NotifyScreenerEntriesParams {
  readonly screenId?: string;
  readonly screenName: string;
  readonly enteredRows: readonly ScreenerRow[];
  readonly prefs: EntryAlertPrefs;
  readonly onlyWhenHidden?: boolean;
  readonly runtime?: EntryAlertRuntime;
}

const entryTonePlayer = createTonePlayer();

function readBooleanProperty(source: object, key: keyof EntryAlertPrefs, fallback: boolean): boolean {
  const value: unknown = Object.getOwnPropertyDescriptor(source, key)?.value;
  return typeof value === "boolean" ? value : fallback;
}

export function parseEntryAlertPrefs(raw: unknown): EntryAlertPrefs {
  if (typeof raw !== "object" || raw === null) return DEFAULT_ENTRY_ALERT_PREFS;
  return {
    sound: readBooleanProperty(raw, "sound", DEFAULT_ENTRY_ALERT_PREFS.sound),
    browser: readBooleanProperty(raw, "browser", DEFAULT_ENTRY_ALERT_PREFS.browser),
  };
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadEntryAlertPrefs(storage: Pick<Storage, "getItem"> | null = defaultStorage()): EntryAlertPrefs {
  if (storage === null) return DEFAULT_ENTRY_ALERT_PREFS;
  try {
    const raw = storage.getItem(ENTRY_ALERT_STORAGE_KEY);
    if (raw === null) return DEFAULT_ENTRY_ALERT_PREFS;
    return parseEntryAlertPrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_ENTRY_ALERT_PREFS;
  }
}

export function saveEntryAlertPrefs(
  prefs: EntryAlertPrefs,
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(ENTRY_ALERT_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    return;
  }
}

export function entryNotificationAccess(): EntryNotificationAccess {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

function defaultNotificationAdapter(): EntryNotificationAdapter | null {
  if (typeof Notification === "undefined") return null;
  return {
    get permission() {
      return Notification.permission;
    },
    create(title, options) {
      new Notification(title, options);
    },
  };
}

const formatCount = (n: number) => n.toLocaleString("ko-KR");

export function formatEntryAnnouncement(enteredRows: readonly ScreenerRow[]): string {
  if (enteredRows.length === 0) return "";
  if (enteredRows.length === 1) return `신규 진입 1종목 · ${enteredRows[0]!.name}`;
  return `신규 진입 ${formatCount(enteredRows.length)}종목`;
}

export function formatEntryNotification(
  screenName: string,
  enteredRows: readonly ScreenerRow[],
): EntryNotificationContent | null {
  if (enteredRows.length === 0) return null;
  const shown = enteredRows.slice(0, 3).map((row) => row.name);
  const rest = enteredRows.length - shown.length;
  const body = rest > 0 ? `${shown.join(", ")} 외 ${formatCount(rest)}종목` : shown.join(", ");
  return {
    title: `${screenName} · 신규 진입 ${formatCount(enteredRows.length)}종목`,
    body,
  };
}

export function primeScreenerEntrySound(): void {
  entryTonePlayer.prime();
}

export function installScreenerEntrySoundPrimer(
  isEnabled: () => boolean,
  target: EventTarget | undefined = typeof window === "undefined" ? undefined : window,
): () => void {
  return installSoundPrimer(isEnabled, entryTonePlayer, target);
}

export function notifyScreenerEntries({
  screenId,
  screenName,
  enteredRows,
  prefs,
  onlyWhenHidden = false,
  runtime,
}: NotifyScreenerEntriesParams): EntryAlertOutcome {
  if (enteredRows.length === 0) {
    return { announcement: "", sounded: false, notified: false };
  }

  const announcement = formatEntryAnnouncement(enteredRows);
  let sounded = false;
  if (prefs.sound) {
    const player = runtime?.player ?? entryTonePlayer;
    sounded = player.play(SCREENER_ENTRY_TONES);
  }

  let notified = false;
  if (prefs.browser) {
    const hidden = runtime?.hidden ?? (typeof document !== "undefined" && document.visibilityState === "hidden");
    const allowedByVisibility = !onlyWhenHidden || hidden;
    const adapter = runtime?.notification !== undefined ? runtime.notification : defaultNotificationAdapter();
    const content = formatEntryNotification(screenName, enteredRows);
    if (allowedByVisibility && adapter !== null && adapter.permission === "granted" && content !== null) {
      try {
        adapter.create(content.title, {
          body: content.body,
          tag: `screener-entry-${screenId ?? "default"}`,
        });
        notified = true;
      } catch {
        notified = false;
      }
    }
  }

  return { announcement, sounded, notified };
}

export function useEntryAlertPrefs(): {
  readonly prefs: EntryAlertPrefs;
  readonly setSound: (enabled: boolean) => void;
  readonly setBrowser: (enabled: boolean) => void;
  readonly update: (patch: Partial<EntryAlertPrefs>) => void;
} {
  const [prefs, setPrefs] = useState<EntryAlertPrefs>(() => loadEntryAlertPrefs());

  const update = useCallback((patch: Partial<EntryAlertPrefs>) => {
    setPrefs((current) => {
      const next: EntryAlertPrefs = {
        sound: patch.sound ?? current.sound,
        browser: patch.browser ?? current.browser,
      };
      if (next.sound === current.sound && next.browser === current.browser) {
        return current;
      }
      saveEntryAlertPrefs(next);
      return next;
    });
  }, []);

  const setSound = useCallback((sound: boolean) => {
    if (sound) primeScreenerEntrySound();
    update({ sound });
  }, [update]);
  const setBrowser = useCallback((browser: boolean) => update({ browser }), [update]);

  return { prefs, setSound, setBrowser, update };
}

export function useEntryNotificationAccess(): {
  readonly access: EntryNotificationAccess;
  readonly requestPermission: () => Promise<EntryNotificationAccess>;
} {
  const [access, setAccess] = useState<EntryNotificationAccess>(entryNotificationAccess);

  const requestPermission = useCallback(async (): Promise<EntryNotificationAccess> => {
    if (typeof Notification === "undefined") {
      setAccess("unsupported");
      return "unsupported";
    }
    if (Notification.permission !== "default") {
      setAccess(Notification.permission);
      return Notification.permission;
    }
    try {
      await Notification.requestPermission();
    } catch {
      const latest = entryNotificationAccess();
      setAccess(latest);
      return latest;
    }
    const latest = entryNotificationAccess();
    setAccess(latest);
    return latest;
  }, []);

  return { access, requestPermission };
}

export const entryAlertsOn = (prefs: EntryAlertPrefs): boolean => prefs.sound || prefs.browser;

export function useEntryAlertToggle(): {
  readonly prefs: EntryAlertPrefs;
  readonly access: EntryNotificationAccess;
  readonly toggle: () => void;
} {
  const { prefs, setSound, setBrowser, update } = useEntryAlertPrefs();
  const { access, requestPermission } = useEntryNotificationAccess();
  const wanted = useRef(entryAlertsOn(prefs));

  const toggle = useCallback(() => {
    wanted.current = !entryAlertsOn(prefs);
    if (!wanted.current) {
      update({ sound: false, browser: false });
      return;
    }
    setSound(true);
    void requestPermission().then((resolved) => {
      if (wanted.current && resolved === "granted") setBrowser(true);
    });
  }, [prefs, requestPermission, setBrowser, setSound, update]);

  return { prefs, access, toggle };
}
