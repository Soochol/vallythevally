// @vitest-environment happy-dom
import { acceptCompletion, startCompletion } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { CodeEditor } from "./CodeEditor";
import type { LanguageService } from "./languageService";

installDomShims();
resetDomAfterEach();

describe("CodeEditor 자동완성 interactionDelay 보호", () => {
  it("자동 완성 목록이 열린 직후 75ms 안에는 Enter/acceptCompletion으로 의도치 않게 삽입하지 않는다", async () => {
    const onChange = vi.fn();
    const service = {
      complete: () => [{ name: "cross_up", kind: "function", signature: "cross_up(a, b)", doc: "doc", example: "" }],
    } as unknown as LanguageService;

    const { container } = render(
      <CodeEditor source="fast = cross_" onChange={onChange} diagnostics={[]} service={service} formatTick={0} />,
    );
    const dom = container.querySelector(".cm-editor")!;
    const view = EditorView.findFromDOM(dom as HTMLElement)!;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    startCompletion(view);

    await waitFor(() => expect(container.querySelector('[role="listbox"]')).toBeTruthy());

    expect(acceptCompletion(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("fast = cross_");
  });
});
