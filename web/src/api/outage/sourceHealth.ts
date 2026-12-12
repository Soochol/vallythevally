import { useOutageStore } from "./outageStore";

export const SOURCE_HEALTH_HEADER = "x-tikk-source-health";

const PRIMARY_SOURCE = "primary";

export type SourcePhase = "up" | "suspect" | "outage" | "probing" | "recovering";

const PHASES: readonly string[] = ["up", "suspect", "outage", "probing", "recovering"] satisfies readonly SourcePhase[];

export function primaryPhaseOf(header: string | null): SourcePhase | null {
  if (header === null) return null;
  for (const entry of header.split(";")) {
    const [name, phase] = entry.trim().split("=");
    if (name === PRIMARY_SOURCE && phase !== undefined && PHASES.includes(phase)) return phase as SourcePhase;
  }
  return null;
}

let lastPhase: SourcePhase | null = null;

export function noteSourceHealth(header: string | null): void {
  const phase = primaryPhaseOf(header);
  if (phase === null) return;
  const previous = lastPhase;
  lastPhase = phase;
  if (phase === "recovering" && previous !== "recovering") useOutageStore.getState().noteRecovery();
}

export function resetSourceHealth(): void {
  lastPhase = null;
}
