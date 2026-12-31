import { deviceStorage } from "../../../lib/deviceStorage";

const STORAGE_KEY = "vally.journal.replay.v1";

export const REPLAY_SPEEDS = [1, 5, 20] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export interface ReplayPrefs {
  readonly open: boolean;
  readonly speed: ReplaySpeed;
}

const FIRST_PREFS: ReplayPrefs = { open: true, speed: 5 };

export function parseReplayPrefs(raw: string | null): ReplayPrefs {
  if (raw === null) return FIRST_PREFS;
  try {
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== "object" || saved === null) return FIRST_PREFS;
    const { open, speed } = saved as Record<string, unknown>;
    return {
      open: typeof open === "boolean" ? open : FIRST_PREFS.open,
      speed: REPLAY_SPEEDS.find((value) => value === speed) ?? FIRST_PREFS.speed,
    };
  } catch {
    return FIRST_PREFS;
  }
}

export const loadReplayPrefs = (): ReplayPrefs => parseReplayPrefs(deviceStorage()?.getItem(STORAGE_KEY) ?? null);

export function saveReplayPrefs(prefs: ReplayPrefs): void {
  try {
    deviceStorage()?.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {}
}

export const nextSpeed = (speed: ReplaySpeed): ReplaySpeed => REPLAY_SPEEDS[(REPLAY_SPEEDS.indexOf(speed) + 1) % REPLAY_SPEEDS.length]!;
