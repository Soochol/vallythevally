// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { DEFAULT_CODE_PANEL_LAYOUT, useCodePanelLayout } from "../../persist/codePanelLayout";
import { installDomShims } from "../../test/domSetup";
import { IndicatorEditor, type IndicatorEditorProps } from "./IndicatorEditor";
import { openMine, transition } from "./panelState";
import type { PlotLook } from "./types";

const loaded = vi.hoisted(() => ({ analyze: (_source: string): unknown => null }));

vi.mock("./language", async () => {
  const module = await import("../../wasm/script/script.js");
  const { default: inlined } = await import("../../wasm/script/script_bg.wasm?url&inline");
  const { indicatorLanguage } = await import("./indicatorLanguage");
  module.initSync({ module: Uint8Array.from(atob(inlined.slice(inlined.indexOf(",") + 1)), (char) => char.charCodeAt(0)) });
  const language = indicatorLanguage(module);
  loaded.analyze = language.analyze;
  return { useIndicatorLanguage: () => language };
});

installDomShims();

afterEach(() => {
  cleanup();
  localStorage.clear();
  useCodePanelLayout.setState(DEFAULT_CODE_PANEL_LAYOUT);
  vi.useRealTimers();
});

const spies = () => ({ onRename: vi.fn(), onDescribe: vi.fn(), onSource: vi.fn(), onParam: vi.fn(), onPlotLook: vi.fn(), onPlace: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onClose: vi.fn(), onFill: vi.fn(), onRetry: vi.fn(), onTune: vi.fn(() => false) });

type Extra = Partial<Pick<IndicatorEditorProps, "base" | "view" | "copied" | "onLogin" | "restore" | "canUndo" | "onCopy" | "description" | "chart" | "removal" | "removed">>;

function Harness({ initial, watch, extra }: { initial: string; watch: ReturnType<typeof spies>; extra: Extra }) {
  const [panel, setPanel] = useState(() => openMine({ id: "mine", name: "이동평균 2", compiled: { source: initial, labels: [] }, look: { place: null, plots: [] } }, null));
  const { source } = panel;
  const [looks, setLooks] = useState<readonly PlotLook[]>([{ label: "20", color: "ind-2", width: 2, view: "line" }]);
  const [params, setParams] = useState<Record<string, number>>({});
  return (
    <IndicatorEditor
      cellId={windowId("chart-1")}
      name="이동평균 2"
      onRename={watch.onRename}
      base={null}
      description="평균선"
      onDescribe={watch.onDescribe}
      view={{ kind: "account", at: 0 }}
      copied={false}
      onRetry={watch.onRetry}
      onLogin={null}
      restore={null}
      source={source}
      onSource={(next, pace) => {
        watch.onSource(next);
        setPanel((now) => transition(now, { type: "edit", change: { type: "source", source: next, labels: null }, before: { type: "source", source: now.source, labels: null }, at: performance.now(), pace }).state);
      }}
      analysis={loaded.analyze(source) as IndicatorEditorProps["analysis"]}
      params={params}
      onParam={(key, value, phase) => {
        watch.onParam(key, value, phase);
        setParams((now) => ({ ...now, [key]: value }));
      }}
      plots={looks}
      onPlotLook={(label, patch) => {
        watch.onPlotLook(label, patch);
        setLooks((now) => [...now.filter((one) => one.label !== label), { label, color: null, width: null, view: null, ...now.find((one) => one.label === label), ...patch }]);
      }}
      place="auto"
      onPlace={watch.onPlace}
      canUndo={false}
      onUndo={() => {
        watch.onUndo();
        setPanel((now) => transition(now, { type: "undo" }).state);
      }}
      onRedo={watch.onRedo}
      onCopy={null}
      chart={null}
      removal={null}
      removed={null}
      onTune={watch.onTune}
      onFill={watch.onFill}
      loading={false}
      onLoading={() => {}}
      load={() => null}
      onClose={watch.onClose}
      {...extra}
    />
  );
}

const AVERAGES = 'plot(sma(close, 5), "5")\nplot(sma(close, 20), "20")';

async function mount(initial = AVERAGES, extra: Extra = {}) {
  const watch = spies();
  const view = render(<Harness initial={initial} watch={watch} extra={extra} />);
  await act(async () => {});
  const source = () => (watch.onSource.mock.calls.at(-1)?.[0] as string | undefined) ?? initial;
  return { ...view, watch, source };
}

const button = (name: string) => screen.getByRole("button", { name });
const tools = (name: string) => within(screen.getByRole("group", { name }));
const editorView = async (container: HTMLElement) => (await import("@codemirror/view")).EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;

async function putCursor(container: HTMLElement, line: number) {
  const view = await editorView(container);
  act(() => view.dispatch({ selection: { anchor: view.state.doc.line(line).from } }));
}

const look = (name: string) => fireEvent.click(button(`${name} 색과 모양`));
const help = (container: HTMLElement) => container.querySelector(".ci-help")!.textContent;

const openDictionary = () => fireEvent.click(button("함수 사전"));

describe("지표 코드 판", () => {
  it("이름과 설명, 저장한 곳을 보이고, 커서가 있는 줄의 뜻은 코드를 밀지 않고 맨 아래에 보인다", async () => {
    const { container } = await mount();
    expect(screen.getByLabelText<HTMLInputElement>("지표 이름").value).toBe("이동평균 2");
    expect(screen.getByLabelText<HTMLInputElement>("지표 설명").value).toBe("평균선");
    expect(screen.getByRole("status").textContent).toBe("저장됨");
    expect(screen.getByRole("status").title).toBe("계정에 저장됨 · 09:00");
    expect(screen.getByRole("combobox", { name: "그리는 자리" }).textContent).toContain("저절로");
    expect(help(container)).toContain("5봉");
    await putCursor(container, 2);
    expect(help(container)).toContain("20봉");
    expect([...container.querySelector(".cm-content")!.children].every((row) => row.classList.contains("cm-line"))).toBe(true);
  });

  it("선을 더하고 지운다. 하나 남은 선은 지울 수 없다", async () => {
    const { watch, source } = await mount();
    fireEvent.click(button("＋ 선 추가"));
    expect(source()).toBe(`${AVERAGES}\nplot(sma(close, 60), "60")`);
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("60", { color: "ind-3", width: 2, view: "line" });
    look("60");
    fireEvent.click(button("60 선 지우기"));
    expect(screen.queryByRole("dialog")).toBeNull();
    look("20");
    fireEvent.click(button("20 선 지우기"));
    expect(source()).toBe('plot(sma(close, 5), "5")');
    look("5");
    expect((button("5 선 지우기") as HTMLButtonElement).disabled).toBe(true);
  });

  it("줄 오른쪽의 그래프를 누르면 지표 설정과 같은 선 판이 열리고, 다시 누르면 닫힌다", async () => {
    const { watch } = await mount();
    look("20");
    expect(tools("20 선").getByRole("button", { name: "2px" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(tools("20 선").getByRole("group", { name: "20 색" })).getAllByRole("button")).toHaveLength(40);
    fireEvent.click(tools("20 선").getByRole("button", { name: /^강한 파랑 / }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { color: "pal-blue-strong" });
    fireEvent.click(tools("20 선").getByRole("button", { name: "3px" }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { width: 3 });
    fireEvent.click(tools("20 선").getByRole("button", { name: "점선" }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { dash: "dotted" });
    fireEvent.click(tools("20 선").getByRole("button", { name: "막대" }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { view: "bar" });
    fireEvent.click(screen.getByRole("switch", { name: "20 보이기" }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { view: "hidden" });
    fireEvent.click(screen.getByRole("switch", { name: "20 보이기" }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { view: null });
    look("20");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("값에 따라 색이 바뀌는 막대는 한 가지 색을 골랐다가 다시 값의 색을 따르게 한다", async () => {
    const { watch } = await mount('plot(volume, "거래량")');
    look("거래량");
    fireEvent.click(button("한 가지 색 고르기"));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("거래량", { color: "ind-1" });
    fireEvent.click(button("봉 색 따르기"));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("거래량", { color: null });
  });

  it("함수 사전은 빈 코드에서만 처음부터 보이고, 단추로 켜고 끈 상태를 기억한다", async () => {
    const dictionary = () => screen.queryByRole("region", { name: "함수 사전" });
    await mount("");
    expect(dictionary()).not.toBeNull();
    cleanup();
    await mount();
    expect(dictionary()).toBeNull();
    openDictionary();
    expect(dictionary()).not.toBeNull();
    cleanup();
    await mount();
    expect(dictionary()).not.toBeNull();
    openDictionary();
    cleanup();
    await mount("");
    expect(dictionary()).toBeNull();
  });

  it("코드가 틀리면 잠시 뒤 줄 번호와 이유를 보이고 선은 마지막으로 맞았던 것을 둔다", async () => {
    vi.useFakeTimers();
    const { source, container } = await mount('plot(sma(close, 5), "5")');
    const broken = 'plot(sma(close, 5), "5"';
    const view = (await import("@codemirror/view")).EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: broken } }));
    expect(screen.queryByRole("button", { name: /^1줄:/ })).toBeNull();
    act(() => vi.advanceTimersByTime(700));
    expect(button("1줄: 괄호 (가 닫히지 않았습니다.")).toBeTruthy();
    fireEvent.click(button("괄호 닫기"));
    expect(source()).toBe(`${broken})`);
    expect(screen.queryByRole("button", { name: /^1줄:/ })).toBeNull();
  });

  it("사전의 넣기는 커서가 없으면 맨 끝에 새 줄로 넣는다", async () => {
    const { source } = await mount();
    openDictionary();
    fireEvent.click(screen.getByRole("button", { name: "예시" }));
    fireEvent.click(button("20일 평균선 그리기 넣기"));
    expect(source()).toBe(`${AVERAGES}\nplot(sma(close, 20), "20일 평균")`);
  });

  it("코드를 눌러 본 뒤의 넣기는 커서가 있는 줄 다음에 넣는다", async () => {
    const { source, container } = await mount();
    const view = (await import("@codemirror/view")).EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
    fireEvent.focus(view.contentDOM);
    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(1).to } }));
    openDictionary();
    fireEvent.click(screen.getByRole("button", { name: "예시" }));
    fireEvent.click(button("20일 평균선 그리기 넣기"));
    expect(source()).toBe('plot(sma(close, 5), "5")\nplot(sma(close, 20), "20일 평균")\nplot(sma(close, 20), "20")');
  });

  it("커서가 든 인자의 이름과 넣는 값을 맨 아래에 보인다", async () => {
    const { container } = await mount('plot(sma(close, 5), "5")');
    const view = await editorView(container);
    act(() => view.dispatch({ selection: { anchor: 'plot(sma(close, '.length } }));
    expect(container.querySelector(".ci-help b")!.textContent).toBe("봉 수");
    expect(help(container)).toContain("작으면 빨리 움직이고");
  });

  it("빈 코드에 예시를 넣으면 이름과 설명을 채워 달라고 알리고, 코드가 있으면 알리지 않는다", async () => {
    const empty = await mount("");
    fireEvent.click(button("20일 평균선 그리기 넣기"));
    expect(empty.watch.onFill).toHaveBeenCalledWith("20일 평균선 그리기", expect.any(String));
    cleanup();
    const written = await mount();
    openDictionary();
    fireEvent.click(screen.getByRole("button", { name: "예시" }));
    fireEvent.click(button("20일 평균선 그리기 넣기"));
    expect(written.watch.onFill).not.toHaveBeenCalled();
  });

  it("없는 이름은 고치기 단추로 바로잡는다", async () => {
    vi.useFakeTimers();
    const { source } = await mount('plot(clos, "값")');
    act(() => vi.advanceTimersByTime(700));
    fireEvent.click(button("고치기 → close"));
    expect(source()).toBe('plot(close, "값")');
  });

  it("조절값 막대를 움직이면 미리 보기를, 놓으면 확정을 알리고 코드는 그대로다", async () => {
    const { watch } = await mount('n = param(20, 5, 60, label="기간")\nplot(sma(close, n), "평균")');
    const slider = screen.getByRole("slider", { name: "기간" });
    fireEvent.change(slider, { target: { value: "30" } });
    expect(watch.onParam).toHaveBeenLastCalledWith("n", 30, "preview");
    fireEvent.pointerUp(slider);
    expect(watch.onParam).toHaveBeenLastCalledWith("n", 30, "commit");
    expect(watch.onSource).not.toHaveBeenCalled();
  });

  it("이름을 고치면 알리고 빈 이름은 알리지 않는다", async () => {
    const { watch } = await mount();
    const name = screen.getByLabelText<HTMLInputElement>("지표 이름");
    fireEvent.change(name, { target: { value: "" } });
    expect(watch.onRename).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "추세선" } });
    expect(watch.onRename).toHaveBeenCalledWith("추세선");
    fireEvent.blur(name);
    expect(name.value).toBe("이동평균 2");
  });

  it("저장 단추는 로그인 전에만 있고, 실패하면 다시 시도를 둔다", async () => {
    const onLogin = vi.fn();
    await mount(AVERAGES, { view: { kind: "local" }, onLogin });
    expect(screen.getByRole("status").textContent).toBe("이 브라우저에만 있음");
    fireEvent.click(button("로그인하고 저장"));
    expect(onLogin).toHaveBeenCalled();
    cleanup();
    const { watch } = await mount(AVERAGES, { view: { kind: "failed" } });
    expect(screen.queryByRole("button", { name: "로그인하고 저장" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("저장하지 못함");
    fireEvent.click(button("다시 시도"));
    expect(watch.onRetry).toHaveBeenCalled();
  });

  it("기본 지표는 이름과 설명을 고칠 수 없고 복사본 만들기를 둔다", async () => {
    const onCopy = vi.fn();
    await mount(AVERAGES, { base: { label: "이동평균", about: "최근 가격의 평균을 이은 선입니다", tag: "기본 지표" }, view: { kind: "original" }, onCopy });
    expect(screen.queryByLabelText("지표 이름")).toBeNull();
    expect(screen.queryByLabelText("지표 설명")).toBeNull();
    expect((button("되돌리기") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button("더 보기"));
    fireEvent.click(screen.getByRole("menuitem", { name: "복사본 만들기" }));
    expect(onCopy).toHaveBeenCalled();
  });

  it("막 만든 복사본은 저장 상태 앞에 복사본을 만들었다고 알린다", async () => {
    await mount(AVERAGES, { copied: true });
    expect(screen.getByRole("status").textContent).toBe("복사본을 만들었습니다 · 저장됨");
  });

  it("처음 코드로는 처음과 다를 때만 누를 수 있다", async () => {
    const run = vi.fn();
    await mount(AVERAGES, { restore: { changed: false, run } });
    fireEvent.click(button("더 보기"));
    expect((screen.getByRole("menuitem", { name: "처음 코드로" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    await mount(AVERAGES, { restore: { changed: true, run } });
    fireEvent.click(button("더 보기"));
    fireEvent.click(screen.getByRole("menuitem", { name: /^처음 코드로/ }));
    expect(run).toHaveBeenCalled();
  });

  it("설명은 비어 있으면 숨고, 더 보기의 설명 적기로 적는다", async () => {
    const { watch } = await mount(AVERAGES, { description: "" });
    expect(screen.queryByLabelText("지표 설명")).toBeNull();
    fireEvent.click(button("더 보기"));
    fireEvent.click(screen.getByRole("menuitem", { name: "설명 적기" }));
    const about = screen.getByLabelText<HTMLInputElement>("지표 설명");
    expect(document.activeElement).toBe(about);
    fireEvent.change(about, { target: { value: "추세" } });
    expect(watch.onDescribe).toHaveBeenCalledWith("추세");
    fireEvent.blur(about);
    expect(screen.queryByLabelText("지표 설명")).toBeNull();
  });

  it.each([[0, "내 지표에서 없앱니다"], [2, "조건검색 조건 2개가 이 지표를 씁니다"]])("지우기는 이 지표를 쓰는 조건검색 조건 %i개에 맞춰 알린다", async (conditions, hint) => {
    const run = vi.fn();
    await mount(AVERAGES, { removal: { conditions, run } });
    fireEvent.click(button("더 보기"));
    fireEvent.click(screen.getByRole("menuitem", { name: `지우기 ${hint}` }));
    expect(run).toHaveBeenCalled();
  });

  it.each([["되면", () => Promise.resolve(), "코드를 복사했습니다"], ["막히면", () => Promise.reject(new Error("막힘")), "코드를 복사하지 못했습니다"]])("코드 전체 복사가 %s 그 결과를 알린다", async (_, writeText, said) => {
    const write = vi.fn(writeText);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText: write } } }));
    await mount();
    fireEvent.click(button("더 보기"));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "코드 전체 복사" })));
    vi.unstubAllGlobals();
    expect(write).toHaveBeenCalledWith(AVERAGES);
    expect(screen.getByRole("status").textContent).toBe(said);
  });
});

const PINE = `//@version=5
indicator("두 평균", overlay=true)
fast = ta.sma(close, 5)
slow = ta.ema(close, 20)
varip count = 0
plot(fast, "빠름")
plot(slow, "느림")`;
const INDICATOR_SOURCE_BYTES = 32 * 1024;
const QUESTION = "파인스크립트로 보입니다. 지표 코드로 바꿀까요?";

async function paste(container: HTMLElement, text: string, from?: number, to = from) {
  const view = await editorView(container);
  const end = view.state.doc.length;
  act(() => view.dispatch({ selection: { anchor: from ?? end, head: to ?? end } }));
  fireEvent.paste(view.contentDOM, { clipboardData: { types: ["text/plain"], getData: (type: string) => (type === "text/plain" ? text : "") } });
  return view;
}

const undoKey = (view: Awaited<ReturnType<typeof editorView>>) => fireEvent.keyDown(view.contentDOM, { key: "z", code: "KeyZ", keyCode: 90, ctrlKey: true });

const typeAtEnd = (view: Awaited<ReturnType<typeof editorView>>, text: string) =>
  act(() => {
    view.contentDOM.blur();
    view.dispatch({ changes: { from: view.state.doc.length, insert: text }, selection: { anchor: view.state.doc.length + text.length }, userEvent: "input.type" });
  });

const said = (container: HTMLElement) => container.querySelector(".ci-say")!.textContent;

describe("파인스크립트 붙여 넣기", () => {
  it("붙여 넣은 글을 그대로 넣고, 바꿀지 묻는다", async () => {
    const { container, source } = await mount("");
    await paste(container, PINE);
    expect(source()).toBe(PINE);
    expect(said(container)).toContain(QUESTION);
  });

  it("바꾸기를 누르면 지표 코드가 되고, 옮긴 줄과 못 옮긴 줄과 다른 줄을 알린다", async () => {
    const { container, source, watch } = await mount("");
    const view = await paste(container, PINE);
    fireEvent.click(button("바꾸기"));
    expect(source()).toContain("fast = sma(close, 5)");
    expect(source()).toContain("# varip count = 0  ← ");
    expect(source()).not.toContain("ta.");
    expect((loaded.analyze(source()) as { ok: boolean }).ok).toBe(true);
    expect(said(container)).toMatch(/^\d+줄을 바꿨습니다\. 옮기지 못한 1줄은 이유와 함께 주석으로 남겼습니다\. 1줄은 파인과 계산이 다릅니다/);
    expect(screen.queryByRole("button", { name: "바꾸기" })).toBeNull();
    expect(view.hasFocus).toBe(true);
    expect(watch.onFill).toHaveBeenCalledExactlyOnceWith("두 평균", "");
    expect(watch.onPlace).toHaveBeenCalledExactlyOnceWith("price");
    typeAtEnd(view, "\n");
    expect(said(container)).not.toContain("바꿨습니다");
  });

  it("바꾼 뒤 지금 코드가 틀렸으면 바꾼 결과와 함께 오류도 보인다", async () => {
    vi.useFakeTimers();
    const { container } = await mount("plot(nothing)\n");
    await paste(container, PINE);
    act(() => vi.advanceTimersByTime(700));
    expect(said(container)).toContain(QUESTION);
    expect(screen.getByRole("button", { name: /^\d+줄:/ })).toBeTruthy();
    fireEvent.click(button("바꾸기"));
    act(() => vi.advanceTimersByTime(700));
    expect(said(container)).toContain("바꿨습니다");
    expect(screen.getByRole("button", { name: /^1줄:/ })).toBeTruthy();
  });

  it("그대로 두기를 누르면 붙여 넣은 글을 두고 묻기를 마친다", async () => {
    const { container, source } = await mount("");
    const view = await paste(container, PINE);
    fireEvent.click(button("그대로 두기"));
    expect(source()).toBe(PINE);
    expect(said(container)).not.toContain(QUESTION);
    expect(view.hasFocus).toBe(true);
  });

  it("다른 것을 고치면 묻기를 마치고, 되돌려도 다시 묻지 않는다", async () => {
    const { container } = await mount("");
    const view = await paste(container, PINE);
    typeAtEnd(view, "x");
    expect(said(container)).not.toContain(QUESTION);
    undoKey(view);
    expect(view.state.doc.toString()).not.toBe(`${PINE}x`);
    expect(said(container)).not.toContain(QUESTION);
  });

  it("파인이 아닌 글은 묻지 않고 그대로 넣는다", async () => {
    const { container, source } = await mount("");
    const ours = 'fast = sma(close, 5)\nplot(fast, "빠름")';
    await paste(container, ours);
    expect(source()).toBe(ours);
    expect(screen.queryByRole("button", { name: "바꾸기" })).toBeNull();
    expect(said(container)).not.toContain(QUESTION);
  });

  it("코드 가운데에 붙여 넣으면 나머지는 두고 겹치는 이름을 바꾼다", async () => {
    const before = 'fast = sma(close, 10)\nplot(fast, "빠름")';
    const after = 'plot(volume, "거래량")';
    const { container, source, watch } = await mount(`${before}\n${after}`);
    await paste(container, PINE, before.length);
    fireEvent.click(button("바꾸기"));
    expect(source().startsWith(`${before}\n`)).toBe(true);
    expect(source().endsWith(`\n${after}`)).toBe(true);
    expect(source()).toContain("fast_2 = sma(close, 5)");
    expect((loaded.analyze(source()) as { ok: boolean }).ok).toBe(true);
    expect(watch.onFill).not.toHaveBeenCalled();
    expect(watch.onPlace).not.toHaveBeenCalled();
  });

  it("이미 있는 알림과 제목이 겹치는 알림 조건은 이유를 적고 남긴다", async () => {
    const before = 'alert(close > open, "오름")';
    const { container, source } = await mount(before);
    await paste(container, '\nalertcondition(close > open, "오름")\nalertcondition(close < open, "내림")');
    fireEvent.click(button("바꾸기"));
    expect(source()).toBe(`${before}\n# alertcondition(close > open, "오름")  ← 제목이 같은 알림이 이미 있어 옮길 수 없습니다\nalert(close < open, "내림")`);
    expect((loaded.analyze(source()) as { ok: boolean }).ok).toBe(true);
  });

  it("바꾼 것은 Ctrl+Z 한 번으로 붙여 넣은 글이 되고, 다음에 치는 글자와 섞이지 않는다", async () => {
    const { container } = await mount("");
    const view = await paste(container, PINE);
    fireEvent.click(button("바꾸기"));
    const converted = view.state.doc.toString();
    typeAtEnd(view, "x");
    undoKey(view);
    expect(view.state.doc.toString()).toBe(converted);
    undoKey(view);
    expect(view.state.doc.toString()).toBe(PINE);
  });

  it("친 직후에 고치기를 눌러도 Ctrl+Z 한 번은 고친 것만 되돌린다", async () => {
    vi.useFakeTimers();
    const { container, source } = await mount('plot(clos, "값")');
    act(() => vi.advanceTimersByTime(700));
    const view = await editorView(container);
    act(() => view.dispatch({ changes: { from: 'plot(clos'.length, insert: " " }, userEvent: "input.type" }));
    fireEvent.click(button("고치기 → close"));
    expect(source()).toBe('plot(close , "값")');
    expect(view.hasFocus).toBe(true);
    act(() => view.contentDOM.blur());
    undoKey(view);
    expect(view.state.doc.toString()).toBe('plot(clos , "값")');
  });

  it("바꾼 코드가 한도를 넘으면 붙여 넣은 글을 두고 알린다", async () => {
    const { container, source } = await mount("");
    const long = ["//@version=5", "if barstate.islast", `    table.cell(board, 0, 0, "${"항목 ".repeat(4_660)}", text_color=color.white)`].join("\n");
    expect(new TextEncoder().encode(long).length).toBeLessThan(INDICATOR_SOURCE_BYTES);
    await paste(container, long);
    fireEvent.click(button("바꾸기"));
    expect(source()).toBe(long);
    expect(said(container)).toContain("바꾼 코드가 너무 길어 바꾸지 않았습니다");
    expect(screen.queryByRole("button", { name: "바꾸기" })).toBeNull();
  });
});
