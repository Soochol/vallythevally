import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { kstDay } from "./kst";

export function secondsToBarEnd(lastBar: UnixSeconds, barSeconds: number, now: UnixSeconds): number | null {
  if (now < lastBar || kstDay(lastBar) !== kstDay(now)) return null;
  return barSeconds - (Math.floor(now - lastBar) % barSeconds);
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

export function formatCountdown(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const rest = `${twoDigits(Math.floor((seconds % 3600) / 60))}:${twoDigits(seconds % 60)}`;
  return hours === 0 ? rest : `${hours}:${rest}`;
}
