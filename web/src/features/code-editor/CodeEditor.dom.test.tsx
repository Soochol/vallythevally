// @vitest-environment happy-dom
import { acceptCompletion, startCompletion } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { CodeEditor, type EditorLanguage, type EditorMemory } from "./CodeEditor";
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

describe("편집기 기억", () => {
  const viewIn = (container: HTMLElement) => EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
  const typed = (memory: EditorMemory) => {
    const first = render(<CodeEditor source="plot(close)" onChange={vi.fn()} diagnostics={[]} service={null} memory={memory} />);
    viewIn(first.container).dispatch({ changes: { from: 11, insert: "\nplot(open)" }, userEvent: "input.type" });
    first.unmount();
  };

  it("다시 열면 그 전에 친 것을 Ctrl+Z로 되돌린다", () => {
    const memory: EditorMemory = { current: null };
    typed(memory);
    const onChange = vi.fn();
    const { container } = render(<CodeEditor source={"plot(close)\nplot(open)"} onChange={onChange} diagnostics={[]} service={null} memory={memory} />);
    fireEvent.keyDown(viewIn(container).contentDOM, { key: "z", code: "KeyZ", ctrlKey: true });
    expect(viewIn(container).state.doc.toString()).toBe("plot(close)");
    expect(onChange).toHaveBeenLastCalledWith("plot(close)");
  });

  it("닫힌 동안 바뀐 코드는 한 번의 고침으로 얹고, 되돌리면 닫기 전 코드가 된다", () => {
    const memory: EditorMemory = { current: null };
    typed(memory);
    const onChange = vi.fn();
    const { container } = render(<CodeEditor source="plot(high)" onChange={onChange} diagnostics={[]} service={null} memory={memory} />);
    expect(viewIn(container).state.doc.toString()).toBe("plot(high)");
    expect(onChange).not.toHaveBeenCalled();
    undo(viewIn(container));
    expect(viewIn(container).state.doc.toString()).toBe("plot(close)\nplot(open)");
  });

  it("닫힌 동안 더 길어진 코드에 오류가 있어도 다시 열려 오류 줄을 보인다", () => {
    const memory: EditorMemory = { current: null };
    typed(memory);
    const longer = `${"plot(high)\n".repeat(20)}import os`;
    const { container } = render(
      <CodeEditor source={longer} onChange={vi.fn()} diagnostics={[{ line: 21, col: 1, category: "blocked", message: "import는 쓸 수 없습니다" }]} service={null} memory={memory} />,
    );
    expect(viewIn(container).state.doc.toString()).toBe(longer);
    expect(container.querySelector(".cm-lintRange-error")?.textContent).toContain("import");
  });
});

describe("사용자가 가린 이름", () => {
  const entry = (name: string, kind: "function" | "user_variable") => ({ name, kind, signature: name, doc: "", example: "" });

  it("자동 완성에서 내장은 빼고 사용자 이름은 남긴다", async () => {
    const service: EditorLanguage = { complete: () => [entry("bb", "function"), entry("bb_upper", "function"), entry("bb", "user_variable")], describe: () => null };
    const { container } = render(<CodeEditor source={"bb = close\nplot(bb"} onChange={vi.fn()} diagnostics={[]} service={service} />);
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    startCompletion(view);
    for (let elapsed = 0; elapsed < 1000 && !container.querySelector('[role="listbox"]'); elapsed += 1) {
      await vi.advanceTimersByTimeAsync(1);
    }
    expect([...container.querySelectorAll('[role="option"] .cm-completionLabel')].map((label) => label.textContent)).toEqual(["bb_upper", "bb"]);
  });

  it("내장 색은 새 대입이 생기면 걷힌다", () => {
    const { container } = render(<CodeEditor source="plot(hl2)" onChange={vi.fn()} diagnostics={[]} service={null} />);
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    const coloured = () => [...container.querySelectorAll(".bt-tok-builtin")].map((token) => token.textContent);
    expect(coloured()).toEqual(["hl2"]);
    view.dispatch({ changes: { from: 0, insert: "hl2 = close\n" } });
    expect(coloured()).toEqual(["close"]);
  });
});
