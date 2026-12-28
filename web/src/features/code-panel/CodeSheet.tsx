import { type ReactNode, useEffect } from "react";
import { useCodePanel } from "../../stores/codePanel";
import { holdCodeSheet } from "../../stores/customIndicatorStage";
import { useSelectionStore } from "../../stores/selection";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { PlateScope } from "../overlay/PagePlate";
import "./codeSheet.css";

const clearsSearch = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement && target.type === "search" && target.value !== "";

function useEscapeToClose(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || ownsChartKeyboard(event) || clearsSearch(event.target)) return;
      if (useSelectionStore.getState().dialog) return;
      event.preventDefault();
      useCodePanel.getState().close();
    };
    document.body.addEventListener("keydown", onKeyDown);
    return () => document.body.removeEventListener("keydown", onKeyDown);
  }, []);
}

export function CodeSheet({ label, children }: { label: string; children?: ReactNode }) {
  useEscapeToClose();
  return (
    <aside ref={holdCodeSheet} className="code-sheet" aria-label={label} data-page-drop="">
      <PlateScope value>{children}</PlateScope>
    </aside>
  );
}
