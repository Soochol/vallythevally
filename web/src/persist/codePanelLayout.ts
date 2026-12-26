import { create } from "zustand";

export interface CodePanelLayout {
  readonly chartShare: number;
  readonly dictionaryWidth: number;
  readonly dictionaryOpen: boolean | null;
}

export const CODE_PANEL_LAYOUT_KEY = "vally.codePanelLayout";

export const DEFAULT_CODE_PANEL_LAYOUT: CodePanelLayout = { chartShare: 0.5, dictionaryWidth: 264, dictionaryOpen: null };

const isShare = (value: unknown): value is number => typeof value === "number" && value > 0 && value < 1;
const isWidth = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export function parseCodePanelLayout(raw: string | null | undefined): CodePanelLayout {
  try {
    const { chartShare, dictionaryWidth, dictionaryOpen } = (JSON.parse(raw ?? "null") ?? {}) as Record<string, unknown>;
    return {
      chartShare: isShare(chartShare) ? chartShare : DEFAULT_CODE_PANEL_LAYOUT.chartShare,
      dictionaryWidth: isWidth(dictionaryWidth) ? dictionaryWidth : DEFAULT_CODE_PANEL_LAYOUT.dictionaryWidth,
      dictionaryOpen: typeof dictionaryOpen === "boolean" ? dictionaryOpen : null,
    };
  } catch {
    return DEFAULT_CODE_PANEL_LAYOUT;
  }
}

function readLayout(): CodePanelLayout {
  try {
    return parseCodePanelLayout(globalThis.localStorage?.getItem(CODE_PANEL_LAYOUT_KEY));
  } catch {
    return DEFAULT_CODE_PANEL_LAYOUT;
  }
}

export const useCodePanelLayout = create<CodePanelLayout>()(readLayout);

export const adjustCodePanelLayout = (patch: Partial<CodePanelLayout>): void => useCodePanelLayout.setState(patch);

export function keepCodePanelLayout(patch: Partial<CodePanelLayout> = {}): void {
  adjustCodePanelLayout(patch);
  try {
    globalThis.localStorage?.setItem(CODE_PANEL_LAYOUT_KEY, JSON.stringify(useCodePanelLayout.getState()));
  } catch {
    return;
  }
}
