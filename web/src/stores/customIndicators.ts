import { create } from "zustand";
import type { CustomIndicatorInput } from "../api/generated/CustomIndicatorInput";
import type { CustomIndicatorLook } from "../api/generated/CustomIndicatorLook";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { setCustomNameSource, type CustomDefinition } from "../lib/customDefinition";
import { usePersistStore, type BootPhase } from "./persist";

export const LOCAL_CUSTOM_INDICATORS_KEY = "vally:custom-indicators:v1";
export const MAX_CUSTOM_INDICATORS = 100;

export interface LibraryEntry {
  id: string;
  name: string;
  source: string;
  look: CustomIndicatorLook;
  revision: number;
  description?: string;
  originSource?: string;
  updatedAt?: UnixSeconds;
  unsaved?: "saving" | "failed";
  definition: CustomDefinition | null;
}

export const changedAtSeconds = (entry: Pick<LibraryEntry, "updatedAt" | "revision" | "unsaved">): UnixSeconds =>
  entry.unsaved || entry.updatedAt === undefined ? Math.floor(entry.revision / 1000) : entry.updatedAt;

export type LibraryState = { status: "loading" | "ready" | "error"; entries: readonly LibraryEntry[] };

export type CustomIndicatorDraft = Omit<CustomIndicatorInput, "revision">;

export const useCustomIndicators = create<LibraryState>()(() => ({ status: "loading", entries: [] }));

setCustomNameSource((id) => useCustomIndicators.getState().entries.find((entry) => entry.id === id)?.name);

type Library = typeof import("./customIndicatorLibrary");

let library: Library | null = null;
let importing: Promise<Library> | null = null;

function withLibrary(): Promise<Library> {
  importing ??= import("./customIndicatorLibrary").then(
    (loaded) => (library = loaded),
    (error: unknown) => {
      importing = null;
      throw error;
    },
  );
  return importing;
}

function failed(error: unknown): void {
  console.warn("내 지표를 불러오지 못했습니다", error);
  useCustomIndicators.setState({ status: "error" });
}

export function ensureCustomIndicators(): Promise<void> {
  return withLibrary().then((loaded) => loaded.loadLibrary(true), failed);
}

export function followCustomIndicators(): Promise<void> {
  return withLibrary().then((loaded) => loaded.followLibrary(), failed);
}

export async function saveEntry(input: CustomIndicatorDraft): Promise<void> {
  return (await withLibrary()).saveDocument(input);
}

export async function discardEntry(id: string): Promise<void> {
  return (await withLibrary()).discardDocument(id);
}

export function removeEntry(id: string): void {
  library?.removeDocument(id);
}

const signedIn = (phase: BootPhase): boolean => phase.kind === "ready" || phase.kind === "offline";

function hasLocalDocuments(): boolean {
  try {
    return localStorage.getItem(LOCAL_CUSTOM_INDICATORS_KEY) !== null;
  } catch {
    return false;
  }
}

function migrateAfterLogin(phase: BootPhase): void {
  if (library || !signedIn(phase) || !hasLocalDocuments()) return;
  void withLibrary().then((loaded) => loaded.loadLibrary(false), failed);
}

usePersistStore.subscribe((state, previous) => {
  if (state.phase !== previous.phase) migrateAfterLogin(state.phase);
});
