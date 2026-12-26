import type { ScriptSpan } from "../../wasm/script/script.js";

type OpenIndicatorCode = (indicatorId: string | null, reveal?: ScriptSpan) => void;

let opener: OpenIndicatorCode | null = null;

export const setIndicatorCodeOpener = (next: OpenIndicatorCode): void => {
  opener = next;
};

export const openIndicatorCode: OpenIndicatorCode = (indicatorId, reveal) => opener?.(indicatorId, reveal);
