import { useOutageStore } from "./outageStore";

export function useOutagePausedInterval(intervalMs: number): number | false {
  return useOutageStore((state) => state.outage !== null) ? false : intervalMs;
}
