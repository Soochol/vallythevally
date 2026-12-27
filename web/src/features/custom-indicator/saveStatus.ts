import { kstIsoMinute } from "../../lib/kst";
import type { SaveStatus } from "./panelSession";
import type { PanelState } from "./panelState";
import { isUnwritten } from "./panelState";

export type SaveView =
  | { readonly kind: "original" | "unwritten" | "saving" | "failed" | "local" }
  | { readonly kind: "broken"; readonly kept: boolean }
  | { readonly kind: "account"; readonly at: number | null };

export interface SaveFacts {
  readonly panel: PanelState;
  readonly save: SaveStatus;
  readonly unsaved: "saving" | "failed" | undefined;
  readonly updatedAt: number | undefined;
  readonly visitor: boolean;
}

export function saveView({ panel, save, unsaved, updatedAt, visitor }: SaveFacts): SaveView {
  if (panel.stage === "fresh" && isUnwritten(panel)) return { kind: "unwritten" };
  if (save === "failed" || unsaved === "failed") return { kind: "failed" };
  if (panel.source !== panel.compiled.source) return { kind: "broken", kept: panel.compiled.source !== "" };
  if (panel.stage === "original") return { kind: "original" };
  if (save === "saving" || unsaved === "saving") return { kind: "saving" };
  return visitor ? { kind: "local" } : { kind: "account", at: updatedAt ?? null };
}

export const justCopied = ({ history }: PanelState): boolean => history.length === 1 && history[0]!.kind === "copy";

export function saveLabel(view: SaveView): string {
  switch (view.kind) {
    case "original":
      return "고치면 복사본이 생김";
    case "unwritten":
      return "코드를 넣으면 저장됨";
    case "saving":
      return "저장하는 중";
    case "failed":
      return "저장하지 못함";
    case "local":
      return "이 브라우저에만 있음";
    case "broken":
      return "저장 안 됨";
    case "account":
      return "저장됨";
  }
}

export function saveText(view: SaveView): string {
  switch (view.kind) {
    case "original":
      return "기본 지표입니다. 코드를 고치면 복사본이 생기고 기본 지표는 그대로 남습니다";
    case "unwritten":
      return "코드를 넣으면 내 지표에 저장됩니다";
    case "saving":
      return "저장하는 중";
    case "failed":
      return "저장하지 못했습니다";
    case "local":
      return "이 브라우저에만 있음";
    case "broken":
      return view.kept ? "아직 저장되지 않았습니다 · 마지막으로 맞은 코드가 남아 있습니다" : "아직 저장되지 않았습니다. 고치면 저장됩니다";
    case "account":
      return view.at === null ? "계정에 저장됨" : `계정에 저장됨 · ${kstIsoMinute(view.at).slice(11)}`;
  }
}
