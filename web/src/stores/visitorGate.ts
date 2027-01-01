import { create } from "zustand";
import { useServerModeStore } from "../api/serverMode";
import type { WindowKind } from "../layout/kinds";
import { isVisitor, useIsVisitor } from "./persist";

export type MemberFeature = "layout" | "watchlist" | "drawing" | "community" | "settings";

export type GatedAction = MemberFeature | "realtime" | "replay" | { readonly window: WindowKind } | { readonly page: string };

const VISITOR_WINDOWS: ReadonlySet<WindowKind> = new Set<WindowKind>(["chart", "book", "trades", "program", "ranking"]);
const VISITOR_PAGES: ReadonlySet<string> = new Set(["workspace", "home", "calendar", "stock"]);

const REALTIME_WINDOWS: ReadonlySet<WindowKind> = new Set<WindowKind>(["book", "trades", "program"]);

export const isRealtimeWindow = (kind: WindowKind): boolean => REALTIME_WINDOWS.has(kind);

export const visitorRealtimeClosed = (): boolean => isVisitor() && useServerModeStore.getState().visitorAccess !== "realtime";

export const useVisitorRealtimeClosed = (): boolean => {
  const visitor = useIsVisitor();
  return useServerModeStore((state) => state.visitorAccess !== "realtime") && visitor;
};

export const useLoginPromptStore = create<{ open: boolean }>()(() => ({ open: false }));

export const openLoginPrompt = (): void => useLoginPromptStore.setState({ open: true });

export const closeLoginPrompt = (): void => useLoginPromptStore.setState({ open: false });

export function needsLogin(action: GatedAction): boolean {
  if (action === "realtime" || action === "replay") return visitorRealtimeClosed();
  if (typeof action === "string") return true;
  return "window" in action ? !VISITOR_WINDOWS.has(action.window) : !VISITOR_PAGES.has(action.page);
}

export function passVisitorGate(action: GatedAction): boolean {
  if (!isVisitor() || !needsLogin(action)) return true;
  openLoginPrompt();
  return false;
}
