const LEGACY_STORAGE_KEY = "vally.chart.legend.indicators-open";
const STORAGE_KEY = "vally.chart.legend.indicators-open-by-cell";
const DEFAULT_CELL_KEY = "default";

let legacyDefault: boolean | null = null;
let pinnedByCell: Map<string, boolean> | null = null;
const listenersByCell = new Map<string, Set<() => void>>();

function cellKey(cellId?: string): string {
  return cellId && cellId.length > 0 ? cellId : DEFAULT_CELL_KEY;
}

function readLegacyDefault(): boolean {
  if (legacyDefault !== null) return legacyDefault;
  try {
    legacyDefault = localStorage.getItem(LEGACY_STORAGE_KEY) !== "0";
  } catch {
    legacyDefault = true;
  }
  return legacyDefault;
}

function loadMap(): Map<string, boolean> {
  if (pinnedByCell !== null) return pinnedByCell;
  const map = new Map<string, boolean>();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === "boolean") map.set(key, value);
        }
      }
    }
  } catch {
    map.clear();
  }
  pinnedByCell = map;
  return map;
}

function saveMap(map: Map<string, boolean>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(map)));
  } catch {
    return;
  }
}

export function resetIndicatorsPinnedCache(): void {
  legacyDefault = null;
  pinnedByCell = null;
}

export function indicatorsPinnedOpen(cellId?: string): boolean {
  const map = loadMap();
  const key = cellKey(cellId);
  return map.get(key) ?? readLegacyDefault();
}

export function setIndicatorsPinnedOpen(cellId: string | undefined, open: boolean): void {
  const key = cellKey(cellId);
  if (indicatorsPinnedOpen(key) === open) return;
  const map = loadMap();
  map.set(key, open);
  saveMap(map);
  const listeners = listenersByCell.get(key);
  if (!listeners) return;
  for (const listener of [...listeners]) listener();
}

export function onIndicatorsPinnedChange(cellId: string | undefined, listener: () => void): () => void {
  const key = cellKey(cellId);
  let listeners = listenersByCell.get(key);
  if (!listeners) {
    listeners = new Set();
    listenersByCell.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) listenersByCell.delete(key);
  };
}
