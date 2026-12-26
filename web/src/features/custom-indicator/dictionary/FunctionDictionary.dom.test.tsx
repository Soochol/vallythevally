// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FunctionDictionary, type FunctionDictionaryProps, SNIPPET_MIME } from "./FunctionDictionary";
import type { RunExample } from "./types";
import { RECIPES } from "./recipes";

afterEach(cleanup);

const runExample: RunExample = () => [{ label: "선", view: "line", values: [1, 2, 3] }];

function mount(props: Partial<FunctionDictionaryProps> = {}) {
  const onInsert = vi.fn();
  const onDragStart = vi.fn();
  const view = render(<FunctionDictionary runExample={runExample} onInsert={onInsert} onDragStart={onDragStart} {...props} />);
  return { ...view, onInsert, onDragStart };
}

const row = (name: RegExp) => screen.getByRole("button", { name, expanded: false });
const openTab = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const search = (value: string) => fireEvent.change(screen.getByLabelText("함수 사전에서 찾기"), { target: { value } });

describe("함수 사전", () => {
  it("하고 싶은 것의 넣기를 누르면 그 항목의 코드를 넘긴다", () => {
    const { onInsert } = mount();
    fireEvent.click(screen.getByRole("button", { name: "20일 평균선 그리기 넣기" }));
    expect(onInsert).toHaveBeenCalledWith(expect.objectContaining({ insert: 'plot(sma(close, 20), "20일 평균")' }));
  });

  it("줄을 누르면 제자리에서 설명·인수·예시·비슷한 말을 펼치고 넣을 수 있다", () => {
    const { onInsert, container } = mount();
    openTab("함수");
    expect(screen.queryByRole("button", { name: "코드에 넣기" })).toBeNull();
    fireEvent.click(row(/^단순 이동평균/));
    const entry = container.querySelector<HTMLElement>(".fd-entry[data-open]")!;
    expect(within(entry).getByText("지금 가격이 평소보다 높은지, 추세가 위인지 볼 때 씁니다.")).toBeTruthy();
    expect(within(entry).getByText("봉 수 n")).toBeTruthy();
    expect(entry.querySelector("pre")!.textContent).toBe("sma(close, 20)");
    expect(within(entry).getByText(/비슷한 말 이평/)).toBeTruthy();
    expect(within(entry).getByRole("img", { name: "단순 이동평균 예시 그림" })).toBeTruthy();
    fireEvent.click(within(entry).getByRole("button", { name: "코드에 넣기" }));
    expect(onInsert).toHaveBeenCalledWith(expect.objectContaining({ name: "sma" }));
    fireEvent.click(within(entry).getByRole("button", { name: "지수 이동평균" }));
    expect(container.querySelector(".fd-entry[data-open] pre")!.textContent).toBe("ema(close, 20)");
  });

  it("예시 계산이 실패해도 목록은 그대로 보인다", () => {
    mount({ runExample: () => { throw new Error("아직 준비 전"); } });
    expect(screen.getAllByRole("img")).toHaveLength(RECIPES.length);
    expect(screen.getByRole("button", { name: "20일 평균선 그리기 넣기" })).toBeTruthy();
  });

  it("방향키로 줄을 옮기고 Enter로 넣는다", () => {
    const { onInsert } = mount();
    openTab("재료");
    const box = screen.getByLabelText("함수 사전에서 찾기");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("종가");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("시가");
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onInsert).toHaveBeenCalledWith(expect.objectContaining({ insert: "open" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(box);
  });

  it("줄을 끌면 코드를 정해진 형식과 글자로 싣는다", () => {
    const { onDragStart } = mount();
    openTab("함수");
    const data = new Map<string, string>();
    fireEvent.dragStart(row(/^RSI/), { dataTransfer: { setData: (type: string, value: string) => data.set(type, value) } });
    expect(Object.fromEntries(data)).toEqual({ [SNIPPET_MIME]: "rsi(close, 14)", "text/plain": "rsi(close, 14)" });
    expect(onDragStart).toHaveBeenCalledWith(expect.objectContaining({ name: "rsi" }));
  });

  it("찾으면 하고 싶은 것과 함수를 함께 보이고, 쓸 수 없는 이름은 이유를 보인다", () => {
    mount();
    search("골든크로스");
    expect(screen.getByRole("button", { name: "골든크로스가 난 날 넣기" })).toBeTruthy();
    expect(row(/^위로 뚫음/)).toBeTruthy();
    search("rank_top");
    expect(screen.getByText(/다른 종목과 견주는 순위는 서버 백테스트에서만/)).toBeTruthy();
    search("없는말");
    expect(screen.getByText('"없는말"에 맞는 설명이 없습니다')).toBeTruthy();
  });

  it("이름을 지정하면 그 항목을 펼쳐 보인다", () => {
    const { rerender, container, onInsert } = mount();
    search("평균");
    rerender(<FunctionDictionary runExample={runExample} onInsert={onInsert} reveal={{ name: "program_net" }} />);
    expect(screen.getByLabelText<HTMLInputElement>("함수 사전에서 찾기").value).toBe("");
    expect(screen.getByRole("button", { name: "재료" }).getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".fd-entry[data-open] pre")!.textContent).toBe("program_net");
    rerender(<FunctionDictionary runExample={runExample} onInsert={onInsert} reveal={{ name: "rank_top" }} />);
    expect(screen.getByText(/다른 종목과 견주는 순위는 서버 백테스트에서만/)).toBeTruthy();
  });
});
