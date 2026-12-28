// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installDomShims } from "../../test/domSetup";
import type { ScriptIndicator } from "../../wasm/script/script";
import { highlightLine } from "../code-editor/codeTokens";
import { drawCalls, removeDrawn } from "./code/plots";
import { planInsert } from "./code/snippet";
import { findEntry } from "./dictionary/dictionary";
import { drawPicture } from "./dictionary/picture";
import { drawnLabels } from "./drawnLabels";
import { valueRows, valueText } from "./lineValues";
import { drawnOn, LineLookPopover } from "./LineTools";
import { plotLooks } from "./panelChart";

installDomShims();
afterEach(cleanup);

const on = (line: number) => ({ line, col: 1, endLine: line, endCol: 1 });
const PAINTED = {
  plots: [],
  marks: [],
  fills: [],
  paints: [
    { label: "과열", kind: "background", at: on(1) },
    { label: "급증", kind: "bar_color", at: on(2) },
  ],
  numbers: [{ label: "돌파가", side: "above", at: on(3) }],
} satisfies Pick<ScriptIndicator, "plots" | "marks" | "fills" | "paints" | "numbers">;
const SOURCE = 'background(close > open, "과열")\nbar_color(close < open, "급증")\nnumber(close > open, close, "돌파가")';

const itemsOn = (line: number) => drawnOn(PAINTED, line);

describe("배경색·봉 색·숫자의 편집", () => {
  it("저장할 모양과 지울 이름에 세 가지가 모두 든다", () => {
    expect(drawnLabels(PAINTED)).toEqual(["과열", "급증", "돌파가"]);
    const indicator = { ...PAINTED } as unknown as ScriptIndicator;
    expect(plotLooks(indicator, { place: null, plots: [{ label: "급증", color: "ind-5", width: null, view: "hidden" }] }, null)).toEqual([
      { label: "과열", color: null, width: null, view: null },
      { label: "급증", color: "ind-5", width: null, view: "hidden" },
      { label: "돌파가", color: null, width: null, view: null },
    ]);
  });

  it("배경은 처음 색이 골라져 있고, 다른 색을 고른 뒤 처음 색을 누르면 되돌린다", () => {
    const onLook = vi.fn();
    const popover = (color: string | null) => (
      <LineLookPopover anchor={{ current: null }} items={itemsOn(1)} plots={[{ label: "과열", color, width: null, view: null }]} removable onLook={onLook} onRemove={vi.fn()} onClose={vi.fn()} />
    );
    const view = render(popover(null));
    const tools = screen.getByRole("group", { name: "과열 배경" });
    expect(within(tools).getByRole("button", { name: "처음 색" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(tools).queryByRole("button", { name: "한 가지 색 고르기" })).toBeNull();
    expect(within(tools).queryByRole("group", { name: "과열 모양" })).toBeNull();

    view.rerender(popover("ind-2"));
    fireEvent.click(screen.getByRole("button", { name: "처음 색" }));
    expect(onLook).toHaveBeenLastCalledWith("과열", { color: null });
  });

  it("숫자는 글자 색을 따르다가 한 가지 색을 고를 수 있다", () => {
    const onLook = vi.fn();
    render(<LineLookPopover anchor={{ current: null }} items={itemsOn(3)} plots={[]} removable onLook={onLook} onRemove={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "한 가지 색 고르기" }));
    expect(onLook).toHaveBeenLastCalledWith("돌파가", { color: expect.stringMatching(/^ind-/) });
  });

  it("줄 옆 값은 조건 줄은 켜짐과 꺼짐, 숫자 줄은 적을 값이다", () => {
    const steps = [
      { line: 1, name: null, values: Float64Array.of(0, 1) },
      { line: 3, name: null, values: Float64Array.of(70_100, 70_200) },
    ];
    const rows = valueRows(SOURCE, steps, PAINTED, [], false);
    expect([rows.get(1)!.shape, valueText(rows.get(1)!, 1)]).toEqual(["flag", "켜짐"]);
    expect([rows.get(3)!.shape, valueText(rows.get(3)!, 1)]).toEqual(["line", "70,200"]);
  });

  it("지우기는 고른 줄만 지우고, 같은 이름으로 만든 함수는 그리는 줄로 보지 않는다", () => {
    expect(drawCalls(SOURCE).map((drawn) => drawn.label)).toEqual(["과열", "급증", "돌파가"]);
    expect(removeDrawn(SOURCE, "급증", () => true)).toBe('background(close > open, "과열")\nnumber(close > open, close, "돌파가")');
    expect(drawCalls('def number(a, b, c):\n    return a\nplot(number(1, 2, "아님"), "선")').map((drawn) => drawn.label)).toEqual(["선"]);
  });

  it.each(["background", "bar_color", "number"])("사전의 %s은 plot으로 감싸지 않고 한 줄로 넣는다", (name) => {
    const entry = findEntry(name)!;
    expect(planInsert("", { from: 0, to: 0 }, entry, () => true)!.source).toBe(entry.insert);
  });

  it("새 함수 이름을 코드에서 색으로 구분한다", () => {
    const kinds = (line: string) => highlightLine(line).filter((token) => ["background", "bar_color", "number", "symbol"].includes(token.text)).map((token) => token.kind);
    expect(kinds("background(c) bar_color(c) number(c)")).toEqual(["strategy", "strategy", "strategy"]);
    expect(kinds('symbol("005930", close)')).toEqual(["builtin"]);
  });

  it("예시 그림은 배경을 위아래 끝까지 칠하고 봉 색과 숫자는 선 곁의 점이다", () => {
    const picture = drawPicture(
      [
        { label: "배경", view: "background", values: [0, 1, 1, 0] },
        { label: "색", view: "bar_color", values: [1, 0, 0, 0] },
        { label: "값", view: "number", values: [NaN, NaN, 12, 13] },
      ],
      [10, 11, 12, 13],
      84,
      48,
    );
    expect(picture.fills.map((area) => [area.d.split("M").length - 1, area.d.includes(" 0h"), area.d.includes("v48")])).toEqual([[2, true, true]]);
    expect(picture.dots.map((dots) => dots.d.split("M").length - 1)).toEqual([1, 2]);
  });
});
