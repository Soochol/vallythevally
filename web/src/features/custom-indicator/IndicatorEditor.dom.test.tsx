// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { DEFAULT_CODE_PANEL_LAYOUT, useCodePanelLayout } from "../../persist/codePanelLayout";
import { installDomShims } from "../../test/domSetup";
import { IndicatorEditor, type IndicatorEditorProps } from "./IndicatorEditor";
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

const spies = () => ({ onRename: vi.fn(), onDescribe: vi.fn(), onSource: vi.fn(), onParam: vi.fn(), onPlotLook: vi.fn(), onPlace: vi.fn(), onUndo: vi.fn(), onClose: vi.fn(), onFill: vi.fn(), onRetry: vi.fn(), onTune: vi.fn(() => false) });

type Extra = Partial<Pick<IndicatorEditorProps, "base" | "view" | "copied" | "onLogin" | "restore" | "canUndo" | "onCopy">>;

function Harness({ initial, watch, extra }: { initial: string; watch: ReturnType<typeof spies>; extra: Extra }) {
  const [source, setSource] = useState(initial);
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
      onSource={(next) => {
        watch.onSource(next);
        setSource(next);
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
      onUndo={watch.onUndo}
      onCopy={null}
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
    expect(screen.getByRole("status").textContent).toBe("계정에 저장됨 · 09:00");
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

  it("줄 오른쪽의 그래프를 누르면 지표 카드와 같은 색상표와 모양·굵기가 열리고, 다시 누르면 닫힌다", async () => {
    const { watch } = await mount();
    look("20");
    expect(tools("20 선").getByRole("radio", { name: "보통" }).getAttribute("aria-checked")).toBe("true");
    expect(within(tools("20 선").getByRole("group", { name: "색상표" })).getAllByRole("button")).toHaveLength(40);
    fireEvent.click(tools("20 선").getByRole("button", { name: /^강한 파랑 / }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { color: "pal-blue-strong" });
    fireEvent.click(tools("20 선").getByRole("radio", { name: "굵게" }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { width: 3 });
    fireEvent.click(tools("20 선").getByRole("radio", { name: "막대" }));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { view: "bar" });
    fireEvent.click(button("20 숨기기"));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { view: "hidden" });
    fireEvent.click(button("20 보이기"));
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
    fireEvent.click(button("저장"));
    expect(onLogin).toHaveBeenCalled();
    cleanup();
    const { watch } = await mount(AVERAGES, { view: { kind: "failed" } });
    expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("저장하지 못했습니다");
    fireEvent.click(button("다시 시도"));
    expect(watch.onRetry).toHaveBeenCalled();
  });

  it("기본 지표는 이름과 설명을 고칠 수 없고 복사본 만들기를 둔다", async () => {
    const onCopy = vi.fn();
    await mount(AVERAGES, { base: { label: "이동평균", about: "최근 가격의 평균을 이은 선입니다" }, view: { kind: "original" }, onCopy });
    expect(screen.queryByLabelText("지표 이름")).toBeNull();
    expect(screen.queryByLabelText("지표 설명")).toBeNull();
    expect((button("되돌리기") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button("더 보기"));
    fireEvent.click(screen.getByRole("menuitem", { name: "복사본 만들기" }));
    expect(onCopy).toHaveBeenCalled();
  });

  it("막 만든 복사본은 저장 상태 앞에 복사본을 만들었다고 알린다", async () => {
    await mount(AVERAGES, { copied: true });
    expect(screen.getByRole("status").textContent).toBe("복사본을 만들었습니다 · 계정에 저장됨 · 09:00");
  });

  it("처음 코드로는 처음과 다를 때만 누를 수 있다", async () => {
    const run = vi.fn();
    await mount(AVERAGES, { restore: { changed: false, run } });
    fireEvent.click(button("더 보기"));
    expect((screen.getByRole("menuitem", { name: "처음 코드로" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    await mount(AVERAGES, { restore: { changed: true, run } });
    fireEvent.click(button("더 보기"));
    fireEvent.click(screen.getByRole("menuitem", { name: "처음 코드로" }));
    expect(run).toHaveBeenCalled();
  });
});
