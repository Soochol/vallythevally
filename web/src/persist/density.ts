export type Density = "ultra" | "compact" | "normal" | "spacious";

export const DENSITY_STORAGE_KEY = "vally.density";

export const DEFAULT_DENSITY: Density = "compact";

export const DENSITY_OPTIONS = [
  { value: "ultra", label: "초촘촘" },
  { value: "compact", label: "촘촘" },
  { value: "normal", label: "보통" },
  { value: "spacious", label: "여유" },
] as const satisfies readonly { value: Density; label: string }[];

export const LIST_ROW_HEIGHT_BY_DENSITY: Readonly<Record<Density, number>> = {
  ultra: 24,
  compact: 28,
  normal: 32,
  spacious: 36,
};

export const TAPE_ROW_HEIGHT_BY_DENSITY: Readonly<Record<Density, number>> = {
  ultra: 18,
  compact: 21,
  normal: 24,
  spacious: 28,
};

export const listRowHeightPx = (density: Density): number => LIST_ROW_HEIGHT_BY_DENSITY[density];

export const tapeRowHeightPx = (density: Density): number => TAPE_ROW_HEIGHT_BY_DENSITY[density];

export const densityLabel = (density: Density): string => DENSITY_OPTIONS.find((option) => option.value === density)!.label;

export const parseDensity = (raw: unknown): Density => {
  if (raw === "ultra" || raw === "compact" || raw === "normal" || raw === "spacious") return raw;
  if (raw === "regular" || raw === "default") return "normal";
  return DEFAULT_DENSITY;
};

interface DensityStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface DensityRoot {
  readonly dataset: { density?: string };
}

interface DensityStorageEvent {
  readonly key: string | null;
  readonly newValue: string | null;
}

interface DensityWindow {
  addEventListener(type: "storage", listener: (event: DensityStorageEvent) => void): void;
}

const browserStorage = (): DensityStorage | null => {
  try {
    return (globalThis as { localStorage?: DensityStorage }).localStorage ?? null;
  } catch {
    return null;
  }
};

const browserRoot = (): DensityRoot | null => {
  const doc = (globalThis as { document?: { documentElement?: DensityRoot } }).document;
  return doc?.documentElement ?? null;
};

export function readDensity(storage: () => DensityStorage | null = browserStorage): Density {
  try {
    return parseDensity(storage()?.getItem(DENSITY_STORAGE_KEY));
  } catch {
    return DEFAULT_DENSITY;
  }
}

export function writeDensity(density: Density, storage: () => DensityStorage | null = browserStorage): void {
  try {
    storage()?.setItem(DENSITY_STORAGE_KEY, density);
  } catch {
    return;
  }
}

const densityListeners = new Set<() => void>();

export function subscribeDensity(listener: () => void): () => void {
  densityListeners.add(listener);
  return () => void densityListeners.delete(listener);
}

export const appliedDensity = (root: DensityRoot | null = browserRoot()): Density =>
  root === null ? DEFAULT_DENSITY : parseDensity(root.dataset.density);

export function applyDensity(density: Density, root: DensityRoot | null = browserRoot()): void {
  if (root !== null) root.dataset.density = density;
  densityListeners.forEach((listener) => listener());
}

const densityFromStorageEvent = (event: DensityStorageEvent): Density | null =>
  event.key === null ? DEFAULT_DENSITY : event.key === DENSITY_STORAGE_KEY ? parseDensity(event.newValue) : null;

let followingOtherTabs = false;

function followDensityOfOtherTabs(): void {
  const win = (globalThis as { window?: DensityWindow }).window;
  if (followingOtherTabs || !win) return;
  followingOtherTabs = true;
  win.addEventListener("storage", (event) => {
    const density = densityFromStorageEvent(event);
    if (density !== null) applyDensity(density);
  });
}

export function chooseDensity(density: Density): void {
  applyDensity(density);
  writeDensity(density);
}

export function applyStoredDensity(): Density {
  const density = readDensity();
  applyDensity(density);
  followDensityOfOtherTabs();
  return density;
}
