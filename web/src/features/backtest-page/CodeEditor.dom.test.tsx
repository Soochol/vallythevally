// @vitest-environment happy-dom
import { acceptCompletion, startCompletion } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { CodeEditor } from "./CodeEditor";
import type { LanguageService } from "./languageService";

installDomShims();
resetDomAfterEach();

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("CodeEditor 자동완성 interactionDelay 보호", () => {
  it("자동 완성 목록이 열린 뒤 75ms 안에는 acceptCompletion이 삽입하지 않고, 지나면 삽입한다", async () => {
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

    for (let elapsed = 0; elapsed < 1000 && !container.querySelector('[role="listbox"]'); elapsed += 1) {
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(container.querySelector('[role="listbox"]')).toBeTruthy();

    await vi.advanceTimersByTimeAsync(74);
    expect(acceptCompletion(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("fast = cross_");

    await vi.advanceTimersByTimeAsync(1);
    expect(acceptCompletion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("fast = cross_up(");
  });
});
