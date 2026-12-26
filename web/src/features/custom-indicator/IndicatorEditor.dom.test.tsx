// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { windowId } from "../../layout/kinds";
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

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const spies = () => ({ onRename: vi.fn(), onDescribe: vi.fn(), onSource: vi.fn(), onParam: vi.fn(), onPlotLook: vi.fn(), onPlace: vi.fn(), onUndo: vi.fn(), onClose: vi.fn(), onNew: vi.fn(), onFill: vi.fn(), onRetry: vi.fn(), onTune: vi.fn(() => false) });

type Extra = Partial<Pick<IndicatorEditorProps, "base" | "view" | "copied" | "onLogin" | "restore" | "canUndo" | "onCopy" | "numberKeys">>;

function Harness({ initial, watch, extra }: { initial: string; watch: ReturnType<typeof spies>; extra: Extra }) {
  const [source, setSource] = useState(initial);
  const [looks, setLooks] = useState<readonly PlotLook[]>([{ label: "20", color: "ind-2", width: 2, view: "line" }]);
  const [params, setParams] = useState<Record<string, number>>({});
  return (
    <IndicatorEditor
      cellId={windowId("chart-1")}
      name="내 이동평균"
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
      numberKeys={null}
      onTune={watch.onTune}
      onFill={watch.onFill}
      onNew={watch.onNew}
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
const lines = () => screen.getByRole("region", { name: "선" });

describe("지표 코드 판", () => {
  it("코드의 선마다 숫자·모양·굵기 줄을 보이고 설명과 저장한 곳, 줄의 뜻과 인자 자리를 보인다", async () => {
    const { container } = await mount();
    expect(screen.getByLabelText<HTMLInputElement>("지표 이름").value).toBe("내 이동평균");
    expect(screen.getByRole("textbox", { name: "지표 코드" }).textContent).toContain("plot(sma(close, 5)");
    expect(screen.getByLabelText<HTMLInputElement>("5 봉 수").value).toBe("5");
    expect(screen.getByRole("combobox", { name: "20 굵기" }).textContent).toContain("보통");
    expect(screen.getByRole("combobox", { name: "그리는 자리" }).textContent).toContain("저절로");
    expect(screen.getByLabelText<HTMLInputElement>("지표 설명").value).toBe("평균선");
    expect(screen.getByRole("status").textContent).toBe("계정에 저장됨 · 09:00");
    expect(container.querySelector(".ci-say")!.textContent).toContain("1줄의 뜻");
  });

  it("숫자를 늘리면 코드와 선 이름이 함께 바뀌고 모양은 새 이름을 따라간다", async () => {
    const { watch, source } = await mount();
    fireEvent.click(button("20 봉 수 늘리기"));
    expect(source()).toBe('plot(sma(close, 5), "5")\nplot(sma(close, 21), "21")');
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("21", { color: "ind-2", width: 2, view: "line" });
    const field = screen.getByLabelText<HTMLInputElement>("21 봉 수");
    fireEvent.change(field, { target: { value: "120" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(source()).toBe('plot(sma(close, 5), "5")\nplot(sma(close, 120), "120")');
  });

  it("선을 더하고 지운다. 하나 남은 선은 지울 수 없다", async () => {
    const { watch, source } = await mount();
    fireEvent.click(button("＋ 선 추가"));
    expect(source()).toBe(`${AVERAGES}\nplot(sma(close, 60), "60")`);
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("60", { color: "ind-3", width: 2, view: "line" });
    fireEvent.click(button("60 선 지우기"));
    fireEvent.click(button("20 선 지우기"));
    expect(source()).toBe('plot(sma(close, 5), "5")');
    expect((button("5 선 지우기") as HTMLButtonElement).disabled).toBe(true);
  });

  it("색 점을 누르면 다음 색을 알린다", async () => {
    const { watch } = await mount();
    fireEvent.click(button("20 색 바꾸기"));
    expect(watch.onPlotLook).toHaveBeenLastCalledWith("20", { color: "ind-3" });
  });

  it("코드가 틀리면 잠시 뒤 줄 번호와 이유를 보이고 선은 마지막으로 맞았던 것을 둔다", async () => {
    vi.useFakeTimers();
    const { source, container } = await mount('plot(sma(close, 5), "5")');
    fireEvent.click(button("5 봉 수 늘리기"));
    const broken = 'plot(sma(close, 6), "6"';
    const view = (await import("@codemirror/view")).EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: broken } }));
    expect(screen.queryByRole("button", { name: /^1줄:/ })).toBeNull();
    expect(within(lines()).getByText("6")).toBeTruthy();
    expect((button("6 봉 수 늘리기") as HTMLButtonElement).disabled).toBe(true);
    act(() => vi.advanceTimersByTime(700));
    expect(button("1줄: 괄호 (가 닫히지 않았습니다.")).toBeTruthy();
    fireEvent.click(button("괄호 닫기"));
    expect(source()).toBe(`${broken})`);
    expect(screen.queryByRole("button", { name: /^1줄:/ })).toBeNull();
  });

  it("사전의 넣기는 커서가 없으면 맨 끝에 새 줄로 넣는다", async () => {
    const { source } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "예시" }));
    fireEvent.click(button("20일 평균선 그리기 넣기"));
    expect(source()).toBe(`${AVERAGES}\nplot(sma(close, 20), "20일 평균")`);
  });

  it("코드를 눌러 본 뒤의 넣기는 커서가 있는 줄 다음에 넣는다", async () => {
    const { source, container } = await mount();
    const view = (await import("@codemirror/view")).EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
    fireEvent.focus(view.contentDOM);
    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(1).to } }));
    fireEvent.click(screen.getByRole("button", { name: "예시" }));
    fireEvent.click(button("20일 평균선 그리기 넣기"));
    expect(source()).toBe('plot(sma(close, 5), "5")\nplot(sma(close, 20), "20일 평균")\nplot(sma(close, 20), "20")');
  });

  it("커서가 든 함수의 인자 자리마다 이름과 넣는 값을 보이고 지금 자리를 가리킨다", async () => {
    const { container } = await mount('plot(sma(close, 5), "5")');
    const view = (await import("@codemirror/view")).EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
    const active = () => container.querySelector(".ci-args [data-active]")?.firstChild?.textContent;
    act(() => view.dispatch({ selection: { anchor: 'plot(sma(cl'.length } }));
    expect(container.querySelector(".ci-args b")!.textContent).toBe("단순 이동평균");
    const first = active();
    act(() => view.dispatch({ selection: { anchor: 'plot(sma(close, '.length } }));
    expect([first, active()].every(Boolean)).toBe(true);
    expect(active()).not.toBe(first);
  });

  it("빈 코드에 예시를 넣으면 이름과 설명을 채워 달라고 알리고, 코드가 있으면 알리지 않는다", async () => {
    const empty = await mount("");
    fireEvent.click(button("20일 평균선 그리기 넣기"));
    expect(empty.watch.onFill).toHaveBeenCalledWith("20일 평균선 그리기", expect.any(String));
    cleanup();
    const written = await mount();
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

  it("선에 하나로 정해지지 않는 숫자는 머리에서 눌러 바꾼다", async () => {
    const { source } = await mount('plot(macd(close, 12, 26, 9), "MACD")');
    fireEvent.click(screen.getByRole("spinbutton", { name: "MACD · 느린 봉 수" }));
    const field = screen.getByRole("textbox", { name: "MACD · 느린 봉 수" });
    fireEvent.change(field, { target: { value: "27" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(source()).toBe('plot(macd(close, 12, 27, 9), "MACD")');
  });

  it("같은 선의 같은 이름 숫자는 함수 이름으로 갈라 부른다", async () => {
    const { source } = await mount('plot(sma(ema(close, 20), 5), "평균")');
    fireEvent.keyDown(screen.getByRole("spinbutton", { name: "평균 · 지수 이동평균 봉 수" }), { key: "ArrowUp" });
    expect(source()).toBe('plot(sma(ema(close, 21), 5), "평균")');
    expect(screen.getByRole("spinbutton", { name: "평균 · 단순 이동평균 봉 수" }).textContent).toBe("5");
  });

  it("차트 설정이 받는 숫자는 코드를 고치지 않는다", async () => {
    const { watch } = await mount('plot(sma(close, 5), "5")');
    watch.onTune.mockReturnValue(true);
    fireEvent.click(button("5 봉 수 늘리기"));
    expect(watch.onTune).toHaveBeenCalledWith(0, 6);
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
    expect(name.value).toBe("내 이동평균");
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
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
    fireEvent.click(button("복사본 만들기"));
    expect(onCopy).toHaveBeenCalled();
  });

  it("막 만든 복사본은 저장 상태 앞에 복사본을 만들었다고 알린다", async () => {
    await mount(AVERAGES, { copied: true });
    expect(screen.getByRole("status").textContent).toBe("복사본을 만들었습니다 · 계정에 저장됨 · 09:00");
  });

  it("처음 코드로는 처음과 다를 때만 누를 수 있다", async () => {
    const run = vi.fn();
    await mount(AVERAGES, { restore: { changed: false, run } });
    expect((button("처음 코드로") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    await mount(AVERAGES, { restore: { changed: true, run } });
    fireEvent.click(button("처음 코드로"));
    expect(run).toHaveBeenCalled();
  });
});
