import { readLastCode } from "../../persist/lastCode";
import { useCodePanel } from "../../stores/codePanel";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { loadScreenPart } from "../shell/screenPart";
import { CodeGlyph } from "./railGlyphs";

export type CodeRailPage = "workspace" | "backtest";

const NAME: Record<CodeRailPage, string> = { workspace: "지표 코드", backtest: "전략 코드" };

const openLast = (page: CodeRailPage) => {
  if (useLayoutMenuPresentation.getState().surface.kind === "menu") layoutMenu.dismissMenu();
  loadScreenPart(() => import("../code-panel/requestCode")).then((module) => module.requestCode({ from: "rail", page, last: readLastCode() }), () => undefined);
};

export function CodeRailButton({ page }: { page: CodeRailPage }) {
  const open = useCodePanel((s) => s.target !== null);
  return (
    <button
      type="button"
      className="page-rail-item"
      title={NAME[page]}
      data-hover-tooltip="icon"
      aria-pressed={open}
      onClick={() => (open ? useCodePanel.getState().close() : openLast(page))}
    >
      <CodeGlyph />
      <span className="sr-only">{NAME[page]}</span>
    </button>
  );
}
