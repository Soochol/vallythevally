import { create } from "zustand";

export const useIndicatorFollow = create<{ pending: Readonly<Record<string, number>>; notes: Readonly<Record<string, string>> }>()(() => ({ pending: {}, notes: {} }));

export const dismissFollowNote = (indicatorId: string): void => useIndicatorFollow.setState((state) => {
  if (state.notes[indicatorId] === undefined) return state;
  const notes = { ...state.notes };
  delete notes[indicatorId];
  return { notes };
});
