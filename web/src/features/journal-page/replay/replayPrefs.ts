import { deviceStorage } from "../../../lib/deviceStorage";

const STORAGE_KEY = "vally.journal.replay.v1";

export const REPLAY_SPEEDS = [1, 5, 20] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

const FIRST_SPEED: ReplaySpeed = 5;

export function parseReplaySpeed(raw: string | null): ReplaySpeed {
  if (raw === null) return FIRST_SPEED;
  try {
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== "object" || saved === null) return FIRST_SPEED;
    const { speed } = saved as Record<string, unknown>;
    return REPLAY_SPEEDS.find((value) => value === speed) ?? FIRST_SPEED;
  } catch {
    return FIRST_SPEED;
  }
}

export const loadReplaySpeed = (): ReplaySpeed => parseReplaySpeed(deviceStorage()?.getItem(STORAGE_KEY) ?? null);

export function saveReplaySpeed(speed: ReplaySpeed): void {
  try {
    deviceStorage()?.setItem(STORAGE_KEY, JSON.stringify({ speed }));
  } catch {}
}

export const nextSpeed = (speed: ReplaySpeed): ReplaySpeed => REPLAY_SPEEDS[(REPLAY_SPEEDS.indexOf(speed) + 1) % REPLAY_SPEEDS.length]!;
