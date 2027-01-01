import { create } from "zustand";
import type { WindowId } from "../layout/kinds";

export interface AxisNote {
  readonly y: number;
  readonly height: number;
}

export type AxisNoteKind = "average" | "countdown";
type AxisNotes = Readonly<Partial<Record<AxisNoteKind, AxisNote>>>;

interface AxisNotesState {
  readonly notes: ReadonlyMap<WindowId, AxisNotes>;
}

const NO_NOTES: AxisNotes = {};

const useAxisNotesStore = create<AxisNotesState>()(() => ({ notes: new Map() }));

export function setAxisNote(cellId: WindowId, kind: AxisNoteKind, note: AxisNote | null): void {
  useAxisNotesStore.setState(({ notes }) => {
    const before = notes.get(cellId) ?? NO_NOTES;
    const { [kind]: shown, ...others } = before;
    if (note === null ? shown === undefined : shown?.y === note.y && shown.height === note.height) return { notes };
    const next = new Map(notes);
    const kept: AxisNotes = note === null ? others : { ...others, [kind]: note };
    if (Object.keys(kept).length === 0) next.delete(cellId);
    else next.set(cellId, kept);
    return { notes: next };
  });
}

export const useAxisNotes = (cellId: WindowId): AxisNotes => useAxisNotesStore((state) => state.notes.get(cellId) ?? NO_NOTES);
