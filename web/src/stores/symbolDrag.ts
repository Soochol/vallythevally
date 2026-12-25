import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { isStockCode } from "../lib/symbol";
import { isVenue } from "../lib/venue";
import { WINDOW_KINDS, type WindowId, type WindowIdentity, type WindowKind } from "../layout/kinds";
import { useLayoutStore } from "./layout";
import { useSelectionStore } from "./selection";
import { TAPE_INDEX_NOTICE, tapeMatrixAddNotice } from "../layout/windows/tapeMatrixConfig";
import { toward } from "../lib/josa";

export const SYMBOL_DRAG_MIME = "application/x-vally-symbol";

interface SymbolDragCell {
  readonly index: number;
  readonly venue?: Venue;
}

export interface SymbolDragPayload {
  readonly code: SymbolCode;
  readonly name: string;
  readonly sourceWindow: WindowId | null;
  readonly cell?: SymbolDragCell;
}

export interface SymbolDropTarget {
  readonly windowId: WindowId;
  readonly kind: WindowKind;
  readonly surface: "panel" | "tab";
}

interface SymbolDragState {
  payload: SymbolDragPayload | null;
  outsideSource: boolean;
  point: { readonly x: number; readonly y: number } | null;
  target: SymbolDropTarget | null;
  verb: string | null;
  start(payload: SymbolDragPayload): void;
  move(point: { readonly x: number; readonly y: number }, outsideSource: boolean): void;
  setTarget(target: SymbolDropTarget | null): void;
  setVerb(verb: string | null): void;
  end(): void;
}

export const isSymbolDropKind = (kind: WindowKind): boolean =>
  WINDOW_KINDS[kind].link === "follows" || kind === "tape_matrix";

const SYMBOL_SET_SOURCES: ReadonlySet<WindowKind> = new Set<WindowKind>(["watchlist", "ranking", "screener"]);

export function canStartSymbolSet(payload: SymbolDragPayload, windows: readonly WindowIdentity[]): boolean {
  if (payload.cell !== undefined || !isStockCode(payload.code)) return false;
  return windows.some((window) => window.id === payload.sourceWindow && SYMBOL_SET_SOURCES.has(window.kind));
}

export const useSymbolDragStore = create<SymbolDragState>((set) => ({
  payload: null,
  outsideSource: false,
  point: null,
  target: null,
  verb: null,
  start: (payload) => set({ payload, outsideSource: false, point: null, target: null, verb: null }),
  move: (point, outsideSource) =>
    set((s) => (s.payload === null ? s : { point, outsideSource, target: outsideSource ? s.target : null })),
  setTarget: (target) =>
    set((s) => {
      if (s.target === target) return s;
      if (s.target && target && s.target.windowId === target.windowId && s.target.surface === target.surface) return s;
      return { target };
    }),
  setVerb: (verb) => set((s) => (s.verb === verb || s.payload === null ? s : { verb })),
  end: () => set({ payload: null, outsideSource: false, point: null, target: null, verb: null }),
}));

export function readDraggedSymbol(dataTransfer: DataTransfer | null): SymbolDragPayload | null {
  const active = useSymbolDragStore.getState().payload;
  if (active !== null) return active;
  if (!dataTransfer) return null;
  const raw = dataTransfer.getData(SYMBOL_DRAG_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SymbolDragPayload>;
    if (typeof parsed.code !== "string" || typeof parsed.name !== "string") return null;
    const cell = readDragCell(parsed.cell);
    return { code: parsed.code as SymbolCode, name: parsed.name, sourceWindow: parsed.sourceWindow ?? null, ...(cell ? { cell } : {}) };
  } catch {
    return null;
  }
}

function readDragCell(raw: unknown): SymbolDragCell | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { index, venue } = raw as { index?: unknown; venue?: unknown };
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return null;
  return typeof venue === "string" && isVenue(venue) ? { index, venue } : { index };
}

export function hasDraggedSymbol(dataTransfer: DataTransfer | null): boolean {
  if (useSymbolDragStore.getState().payload !== null) return true;
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(SYMBOL_DRAG_MIME);
}

export function canDropDraggedSymbol(dataTransfer: DataTransfer | null, targetWindow: WindowId): boolean {
  const active = useSymbolDragStore.getState().payload;
  if (active !== null) return active.sourceWindow !== targetWindow;
  return hasDraggedSymbol(dataTransfer);
}

let cachedBlankImage: HTMLCanvasElement | null = null;

export function emptyDragImage(): HTMLCanvasElement {
  if (!cachedBlankImage) {
    cachedBlankImage = document.createElement("canvas");
    cachedBlankImage.width = 1;
    cachedBlankImage.height = 1;
  }
  return cachedBlankImage;
}

export function symbolDropBadgeText(kind: WindowKind, payload: SymbolDragPayload): string {
  if (kind === "tape_matrix" && !isStockCode(payload.code)) return TAPE_INDEX_NOTICE;
  if (kind === "tape_matrix") return `미니 그리드 첫 빈 칸에 ${payload.name}(${payload.code}) 추가`;
  return `${toward(`${payload.name}(${payload.code})`)} 전환`;
}

export function symbolDragProps(payload: SymbolDragPayload) {
  return {
    draggable: true,
    onDragStart: (e: { dataTransfer: DataTransfer | null; stopPropagation(): void }) => {
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(SYMBOL_DRAG_MIME, JSON.stringify(payload));
        if (typeof e.dataTransfer.setDragImage === "function") {
          e.dataTransfer.setDragImage(emptyDragImage(), 0, 0);
        }
      }
      useSymbolDragStore.getState().start(payload);
    },
    onDragEnd: () => {
      useSymbolDragStore.getState().end();
    },
  };
}

export function applySymbolDrop(
  windowId: WindowId,
  kind: WindowKind,
  payload: SymbolDragPayload,
  surface: "panel" | "tab",
): void {
  if (kind === "tape_matrix") {
    const result = useLayoutStore.getState().addTapeMatrixSymbol(windowId, payload.code, payload.cell?.venue);
    const notice = tapeMatrixAddNotice(result);
    if (notice) useSelectionStore.getState().showToast(notice);
    if (surface === "tab") useLayoutStore.getState().selectTab(windowId);
    useSymbolDragStore.getState().end();
    return;
  }
  const { notice } = useLayoutStore.getState().dropSymbolOnWindow(windowId, { code: payload.code, name: payload.name });
  if (notice) useSelectionStore.getState().showToast(notice);
  if (surface === "tab") useLayoutStore.getState().selectTab(windowId);
  useSymbolDragStore.getState().end();
}
