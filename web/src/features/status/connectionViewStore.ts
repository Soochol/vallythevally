import { create } from "zustand";
import type { ConnectionView } from "./connectionView";

const BEFORE_HOST: ConnectionView = { tone: "gray", pulse: null, recovered: false, text: "", brief: "", action: null };

export const useConnectionViewStore = create<{ view: ConnectionView }>()(() => ({ view: BEFORE_HOST }));

export function sameConnectionView(a: ConnectionView, b: ConnectionView): boolean {
  return (
    a.tone === b.tone &&
    a.text === b.text &&
    a.brief === b.brief &&
    a.recovered === b.recovered &&
    a.pulse?.key === b.pulse?.key &&
    a.pulse?.count === b.pulse?.count &&
    a.action?.kind === b.action?.kind &&
    a.action?.label === b.action?.label &&
    a.action?.enabled === b.action?.enabled
  );
}
