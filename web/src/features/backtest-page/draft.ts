import { DEFAULT_SOURCE } from "./defaultSource";

const DRAFT_KEY = "vally.backtest.draft";

export function readDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? DEFAULT_SOURCE;
  } catch {
    return DEFAULT_SOURCE;
  }
}

export function writeDraft(source: string) {
  try {
    localStorage.setItem(DRAFT_KEY, source);
  } catch {
    return;
  }
}

