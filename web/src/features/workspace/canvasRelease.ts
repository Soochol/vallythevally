import { create } from "zustand";

export const useMaximizeRelease = create<{ revision: number }>(() => ({ revision: 0 }));

export const releaseMaximization = () => useMaximizeRelease.setState((s) => ({ revision: s.revision + 1 }));
