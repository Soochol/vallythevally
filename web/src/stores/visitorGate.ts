import { create } from "zustand";
import type { PageId } from "../features/page-rail/pages";
import type { WindowKind } from "../layout/kinds";
import { isVisitor } from "./persist";
import { useSelectionStore } from "./selection";

export type MemberFeature = "layout" | "watchlist" | "drawing" | "replay" | "similar" | "community" | "settings";

export type GatedAction = MemberFeature | { readonly window: WindowKind } | { readonly page: PageId };

const VISITOR_WINDOWS: ReadonlySet<WindowKind> = new Set<WindowKind>(["chart", "book", "trades", "program", "ranking"]);
const VISITOR_PAGES: ReadonlySet<PageId> = new Set<PageId>(["workspace", "home"]);

export const useLoginPromptStore = create<{ open: boolean }>()(() => ({ open: false }));

export const openLoginPrompt = (): void => useLoginPromptStore.setState({ open: true });

export const closeLoginPrompt = (): void => useLoginPromptStore.setState({ open: false });

export function needsLogin(action: GatedAction): boolean {
  if (typeof action === "string") return true;
  return "window" in action ? !VISITOR_WINDOWS.has(action.window) : !VISITOR_PAGES.has(action.page);
}

export function passVisitorGate(action: GatedAction): boolean {
  if (!isVisitor() || !needsLogin(action)) return true;
  useSelectionStore.getState().closeDialog();
  openLoginPrompt();
  return false;
}
