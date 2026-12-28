// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { showUsedLines, usedLines, USED_LABEL } from "./usedLines";

installDomShims();
resetDomAfterEach();

describe("조건검색에서 쓰는 줄 표시", () => {
  it("한 줄의 값 여럿을 써도 그 줄에는 한 번만 붙인다", () => {
    const view = new EditorView({ doc: "위, 가운데, 아래 = bb(close, 20, 2)\nplot(위)", parent: document.body, extensions: [usedLines] });
    view.dispatch({ effects: showUsedLines.of([1, 1, 1, 2]) });
    expect([...view.dom.querySelectorAll(".cm-line")].map((line) => line.querySelectorAll(".ci-used").length)).toEqual([1, 1]);
    expect(view.dom.querySelector(".ci-used")?.textContent).toBe(USED_LABEL);
    view.destroy();
  });
});
