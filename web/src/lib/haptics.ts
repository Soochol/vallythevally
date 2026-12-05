export type HapticKind = "accepted" | "filled" | "rejected";

export const HAPTIC_PATTERNS: Readonly<Record<HapticKind, number | readonly number[]>> = {
  accepted: 10,
  filled: [20, 40, 20],
  rejected: [60],
};

export const HAPTICS_STORAGE_KEY = "vally.haptics";

export interface VibrationDevice {
  readonly vibrate?: (pattern: number | number[]) => boolean;
}

const deviceOf = (): VibrationDevice | undefined => (typeof navigator === "undefined" ? undefined : navigator);

const readEnabled = (): boolean => {
  try {
    return globalThis.localStorage?.getItem(HAPTICS_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
};

let enabled = readEnabled();
const listeners = new Set<() => void>();

export const isHapticsEnabled = (): boolean => enabled;

export function setHapticsEnabled(next: boolean): void {
  if (next === enabled) return;
  enabled = next;
  try {
    globalThis.localStorage?.setItem(HAPTICS_STORAGE_KEY, next ? "on" : "off");
  } catch {
    enabled = next;
  }
  for (const listener of listeners) listener();
}

export function subscribeHaptics(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const hapticsSupported = (device: VibrationDevice | undefined = deviceOf()): boolean => typeof device?.vibrate === "function";

export function vibrateFor(kind: HapticKind, device: VibrationDevice | undefined = deviceOf()): boolean {
  if (!enabled || !hapticsSupported(device)) return false;
  const pattern = HAPTIC_PATTERNS[kind];
  return device!.vibrate!(typeof pattern === "number" ? pattern : [...pattern]);
}
