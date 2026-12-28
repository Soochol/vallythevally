import type { WindowId } from "../../layout/kinds";
import type { ConditionLink } from "../../stores/conditionLink";
import type { ScriptSpan } from "../../wasm/script/script.js";

export interface ScreenerCodeRequest {
  readonly indicatorId: string | null;
  readonly window: WindowId | null;
  readonly link?: ConditionLink;
  readonly reveal?: ScriptSpan;
}

type OpenIndicatorCode = (request: ScreenerCodeRequest) => void;

let opener: OpenIndicatorCode | null = null;

export const setIndicatorCodeOpener = (next: OpenIndicatorCode): void => {
  opener = next;
};

export const openIndicatorCode: OpenIndicatorCode = (request) => opener?.(request);
