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

const row = (name: string) => screen.getByRole("group", { name });
const openTab = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const search = (value: string) => fireEvent.change(screen.getByLabelText("함수 사전에서 찾기"), { target: { value } });

describe("함수 사전", () => {
  it("예시의 넣기를 누르면 그 항목의 코드를 넘긴다", () => {
    const { onInsert } = mount();
    fireEvent.click(screen.getByRole("button", { name: "20일 평균선 그리기 넣기" }));
    expect(onInsert).toHaveBeenCalledWith(expect.objectContaining({ insert: 'plot(sma(close, 20), "20일 평균")' }));
  });

  it("함수와 재료는 펼치지 않고 쓰는 법과 계산 방법, 단위와 나오는 봉을 바로 보이며 그림은 없다", () => {
    const { onInsert } = mount();
    openTab("함수");
    expect(within(row("가중 이동평균")).getByLabelText("wma(값, n)")).toBeTruthy();
    expect(within(row("가중 이동평균")).getByText("비중이 한 봉마다 일정하게 줄어드는 평균")).toBeTruthy();
    expect(within(row("볼린저 밴드 위")).getByLabelText("bb_upper(값, n=20, k=2)")).toBeTruthy();
    expect(screen.queryAllByRole("img")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "가중 이동평균 넣기" }));
    expect(onInsert).toHaveBeenCalledWith(expect.objectContaining({ name: "wma" }));
    openTab("재료");
    expect(within(row("외국인 순매수")).getByText("원 · 일봉 이상")).toBeTruthy();
    expect(within(row("거래량")).getAllByText("거래량")).toHaveLength(1);
  });

  it("예시도 펼치지 않고 묶음마다 그림과 넣을 코드, 설명을 바로 보인다", () => {
    mount();
    expect(screen.getByRole("heading", { name: "평균과 추세" })).toBeTruthy();
    const example = within(row("20일 평균선 그리기"));
    expect(example.getByRole("img")).toBeTruthy();
    expect(example.getByText('plot(sma(close, 20), "20일 평균")')).toBeTruthy();
    expect(example.getByText("종가의 20봉 평균")).toBeTruthy();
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
    fireEvent.dragStart(row("RSI"), { dataTransfer: { setData: (type: string, value: string) => data.set(type, value) } });
    expect(Object.fromEntries(data)).toEqual({ [SNIPPET_MIME]: "rsi(close, 14)", "text/plain": "rsi(close, 14)" });
    expect(onDragStart).toHaveBeenCalledWith(expect.objectContaining({ name: "rsi" }));
  });

  it("찾으면 예시과 함수를 함께 보이고, 쓸 수 없는 이름은 이유를 보인다", () => {
    mount();
    search("골든크로스");
    expect(screen.getByRole("button", { name: "골든크로스가 난 날 넣기" })).toBeTruthy();
    expect(row("위로 뚫음")).toBeTruthy();
    search("rank_top");
    expect(screen.getByText(/다른 종목과 견주는 순위는 서버 백테스트에서만/)).toBeTruthy();
    search("없는말");
    expect(screen.getByText('"없는말"에 맞는 설명이 없습니다')).toBeTruthy();
  });
});
