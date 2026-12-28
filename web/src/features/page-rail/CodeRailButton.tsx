import { readLastCode } from "../../persist/lastCode";
import { useCodePanel } from "../../stores/codePanel";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { loadScreenPart } from "../shell/screenPart";
import { CodeGlyph } from "./railGlyphs";

const openLast = () => {
  if (useLayoutMenuPresentation.getState().surface.kind === "menu") layoutMenu.dismissMenu();
  loadScreenPart(() => import("../code-panel/requestCode")).then((module) => module.requestCode({ from: "rail", last: readLastCode() }), () => undefined);
};

export function CodeRailButton() {
  const open = useCodePanel((s) => s.target !== null);
  return (
    <button
      type="button"
      className="page-rail-item"
      title="지표 코드"
      data-hover-tooltip="icon"
      aria-pressed={open}
      onClick={() => (open ? useCodePanel.getState().close() : openLast())}
    >
      <CodeGlyph />
      <span className="sr-only">지표 코드</span>
    </button>
  );
}
