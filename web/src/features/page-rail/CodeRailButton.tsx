import { keyTitle } from "../../lib/hotkeys";
import { useCodePanel } from "../../stores/codePanel";
import { useActionKeys } from "../../stores/ui";
import { type CodeRailPage, toggleCodePanel } from "../code-panel/toggleCodePanel";
import { CodeGlyph } from "./railGlyphs";

export type { CodeRailPage };

const NAME: Record<CodeRailPage, string> = { workspace: "지표 코드", backtest: "전략 코드" };

export function CodeRailButton({ page }: { page: CodeRailPage }) {
  const open = useCodePanel((s) => s.target !== null);
  const keys = useActionKeys();
  return (
    <button
      type="button"
      className="page-rail-item"
      title={page === "workspace" ? keyTitle(NAME[page], keys, "codePanel") : NAME[page]}
      data-hover-tooltip="icon"
      aria-pressed={open}
      onClick={() => toggleCodePanel(page)}
    >
      <CodeGlyph />
      <span className="sr-only">{NAME[page]}</span>
    </button>
  );
}
