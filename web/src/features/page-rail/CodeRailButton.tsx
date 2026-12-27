import { useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { loadScreenPart } from "../shell/screenPart";
import { CodeGlyph } from "./railGlyphs";

const openLast = () => {
  if (useLayoutMenuPresentation.getState().surface.kind === "menu") layoutMenu.dismissMenu();
  loadScreenPart(() => import("../custom-indicator/openLastCode")).then((module) => module.openLastCode(), () => undefined);
};

export function CodeRailButton() {
  const open = useCustomIndicatorPanel((s) => s.target !== null);
  return (
    <button
      type="button"
      className="page-rail-item"
      title="지표 코드"
      data-hover-tooltip="icon"
      aria-pressed={open}
      onClick={() => (open ? useCustomIndicatorPanel.getState().close() : openLast())}
    >
      <CodeGlyph />
      <span className="sr-only">지표 코드</span>
    </button>
  );
}
