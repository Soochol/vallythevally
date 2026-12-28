export type Density = "nano" | "micro" | "ultra" | "compact" | "normal" | "spacious";

export type DensityStep = 1 | 2 | 3 | 4 | 5 | 6;

export interface DensitySpec {
  readonly value: Density;
  readonly step: DensityStep;
  readonly label: string;
  readonly listRowPx: number;
  readonly tapeRowPx: number;
  readonly ladderRowPx: number;
  readonly rowFontPx: number;
  readonly rowSubFontPx: number;
  readonly winColheadPx: number;
  readonly winPadXPx: number;
  readonly winPadXsPx: number;
  readonly winGapPx: number;
  readonly winChipPx: number;
}

export const DENSITY_STORAGE_KEY = "vally.density";

export const DEFAULT_DENSITY: Density = "compact";

export const MIN_DENSITY_STEP: DensityStep = 1;

export const MAX_DENSITY_STEP: DensityStep = 6;

export const DENSITY_SCALE = [
  { value: "nano", step: 1, label: "최대 밀집", listRowPx: 16, tapeRowPx: 14, ladderRowPx: 14, rowFontPx: 11, rowSubFontPx: 11, winColheadPx: 19, winPadXPx: 6, winPadXsPx: 4, winGapPx: 2, winChipPx: 14 },
  { value: "micro", step: 2, label: "밀집", listRowPx: 20, tapeRowPx: 16, ladderRowPx: 16, rowFontPx: 12, rowSubFontPx: 11, winColheadPx: 20, winPadXPx: 6, winPadXsPx: 4, winGapPx: 2, winChipPx: 14 },
  { value: "ultra", step: 3, label: "초촘촘", listRowPx: 24, tapeRowPx: 18, ladderRowPx: 18, rowFontPx: 13, rowSubFontPx: 12, winColheadPx: 21, winPadXPx: 8, winPadXsPx: 6, winGapPx: 3, winChipPx: 15 },
  { value: "compact", step: 4, label: "촘촘", listRowPx: 26, tapeRowPx: 21, ladderRowPx: 21, rowFontPx: 14, rowSubFontPx: 12, winColheadPx: 22, winPadXPx: 12, winPadXsPx: 8, winGapPx: 4, winChipPx: 16 },
  { value: "normal", step: 5, label: "보통", listRowPx: 32, tapeRowPx: 24, ladderRowPx: 24, rowFontPx: 14, rowSubFontPx: 12, winColheadPx: 26, winPadXPx: 12, winPadXsPx: 8, winGapPx: 5, winChipPx: 18 },
  { value: "spacious", step: 6, label: "여유", listRowPx: 36, tapeRowPx: 28, ladderRowPx: 28, rowFontPx: 15, rowSubFontPx: 13, winColheadPx: 28, winPadXPx: 14, winPadXsPx: 10, winGapPx: 6, winChipPx: 20 },
] as const satisfies readonly DensitySpec[];

export const DENSITY_OPTIONS = DENSITY_SCALE;

const DENSITY_SPEC_BY_VALUE: Readonly<Record<Density, DensitySpec>> = {
  nano: DENSITY_SCALE[0],
  micro: DENSITY_SCALE[1],
  ultra: DENSITY_SCALE[2],
  compact: DENSITY_SCALE[3],
  normal: DENSITY_SCALE[4],
  spacious: DENSITY_SCALE[5],
};

const mapDensity = <T,>(pick: (spec: DensitySpec) => T): Readonly<Record<Density, T>> => ({
  nano: pick(DENSITY_SPEC_BY_VALUE.nano),
  micro: pick(DENSITY_SPEC_BY_VALUE.micro),
  ultra: pick(DENSITY_SPEC_BY_VALUE.ultra),
  compact: pick(DENSITY_SPEC_BY_VALUE.compact),
  normal: pick(DENSITY_SPEC_BY_VALUE.normal),
  spacious: pick(DENSITY_SPEC_BY_VALUE.spacious),
});

export const LIST_ROW_HEIGHT_BY_DENSITY: Readonly<Record<Density, number>> = mapDensity((spec) => spec.listRowPx);

export const TAPE_ROW_HEIGHT_BY_DENSITY: Readonly<Record<Density, number>> = mapDensity((spec) => spec.tapeRowPx);

export const LADDER_ROW_HEIGHT_BY_DENSITY: Readonly<Record<Density, number>> = mapDensity((spec) => spec.ladderRowPx);

export const densitySpec = (density: Density): DensitySpec => DENSITY_SPEC_BY_VALUE[density];

export const densityStep = (density: Density): DensityStep => DENSITY_SPEC_BY_VALUE[density].step;

export const densityFromStep = (step: number): Density => {
  if (!Number.isFinite(step)) return DEFAULT_DENSITY;
  const clamped = Math.min(MAX_DENSITY_STEP, Math.max(MIN_DENSITY_STEP, Math.round(step)));
  return DENSITY_SCALE[clamped - 1]?.value ?? DEFAULT_DENSITY;
};

export const listRowHeightPx = (density: Density): number => LIST_ROW_HEIGHT_BY_DENSITY[density];

export const PAIR_ROW_EXTRA_PX = 20;

export const pairRowHeightPx = (density: Density): number => listRowHeightPx(density) + PAIR_ROW_EXTRA_PX;

export const tapeRowHeightPx = (density: Density): number => TAPE_ROW_HEIGHT_BY_DENSITY[density];

export const densityLabel = (density: Density): string => DENSITY_SPEC_BY_VALUE[density].label;

export const isDensity = (raw: unknown): raw is Density =>
  typeof raw === "string" && Object.hasOwn(DENSITY_SPEC_BY_VALUE, raw);

export const parseSavedDensity = (raw: unknown): Density | null => {
  if (isDensity(raw)) return raw;
  return raw === "relaxed" || raw === "max" ? "spacious" : null;
};

export const parseDensity = (raw: unknown): Density => {
  const saved = parseSavedDensity(raw);
  if (saved !== null) return saved;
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

let peekedOver: Density | null = null;

export const chosenDensity = (): Density => peekedOver ?? appliedDensity();

export function peekDensity(density: Density): void {
  if (density === chosenDensity()) return endDensityPeek();
  if (density === appliedDensity()) return;
  peekedOver = chosenDensity();
  applyDensity(density);
}

export function endDensityPeek(): void {
  if (peekedOver === null) return;
  const chosen = peekedOver;
  peekedOver = null;
  applyDensity(chosen);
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
    if (density === null) return;
    peekedOver = null;
    applyDensity(density);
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
