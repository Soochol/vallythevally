import { readLastCode } from "../../persist/lastCode";
import { useCodePanel } from "../../stores/codePanel";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { loadScreenPart } from "../shell/screenPart";

export type CodeRailPage = "workspace" | "backtest";

export function toggleCodePanel(page: CodeRailPage): void {
  if (useCodePanel.getState().target !== null) {
    useCodePanel.getState().close();
    return;
  }
  if (useLayoutMenuPresentation.getState().surface.kind === "menu") layoutMenu.dismissMenu();
  loadScreenPart(() => import("./requestCode")).then((module) => module.requestCode({ from: "rail", page, last: readLastCode() }), () => undefined);
}
