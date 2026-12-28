// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { BacktestTradeColumns } from "../../../api/generated/BacktestTradeColumns";
import init, * as script from "../../../wasm/script/script.js";
import scriptWasm from "../../../wasm/script/script_bg.wasm?url&inline";
import { locate, type Located } from "../codeText";
import { DEFAULT_SOURCE } from "../defaultSource";
import { dotPath, exitScale } from "./exitPicture";
import { EIGHT_WITH_OR, WITH_LOOP } from "./fixtures/complexStrategies";
import { RuleSentenceView } from "./RuleSentence";

beforeAll(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  await init({ module_or_path: Uint8Array.from(atob(scriptWasm.slice(scriptWasm.indexOf(",") + 1)), (letter) => letter.charCodeAt(0)) });
});

afterEach(cleanup);

const read = (source: string): Located => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics[0]?.message);
  return locate(source, analysis.source);
};

interface Props {
  source: string;
  columns?: BacktestTradeColumns | null;
  stale?: boolean;
  onTune?: (source: string, merge: boolean) => void;
  onOpenCode?: (at: { line: number; col: number }) => void;
}

function Page({ source, columns = null, stale = false, onTune, onOpenCode }: Props) {
  const [located, setLocated] = useState(() => read(source));
  return (
    <>
      <RuleSentenceView
        analysis={script.analyze(located.source)}
        located={located}
        startedFrom={null}
        current
        waiting={false}
        analyze={script.analyze}
        onTune={(next, merge) => {
          onTune?.(next.source, merge);
          setLocated(next);
        }}
        outcome={null}
        columns={columns}
        stale={stale}
        onOpenCode={onOpenCode ?? (() => undefined)}
      />
      <pre data-testid="code">{located.source}</pre>
    </>
  );
}

const code = () => screen.getByTestId("code").textContent ?? "";
const buy = () => screen.getByRole("region", { name: "사는 조건" });
const lines = () => [...buy().querySelectorAll(".bt-condition")].map((row) => row.querySelector(".bt-condition-text, .bt-code-condition")?.textContent);
const removeButtons = () => within(buy()).queryAllByRole("button", { name: / 빼기$/ });

describe("살 때", () => {
  test("네 줄까지 보이고 나머지는 펴고 접는다. 또는 묶음은 가르지 않는다", () => {
    render(<Page source={EIGHT_WITH_OR} />);
    expect(lines()).toEqual(["60일 신고가", "거래대금 20일 평균의 2배 넘음", "5일 프로그램 순매수 합 플러스", "5일 고래 순매수 합 플러스"]);
    expect(within(buy()).getByText("하나라도")).toBeTruthy();
    const more = within(buy()).getByRole("button", { name: "5개 더 보기" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(lines()).toHaveLength(9);
    fireEvent.click(within(buy()).getByRole("button", { name: "접기" }));
    expect(lines()).toHaveLength(4);
  });

  test("묶음을 넣으면 네 줄을 넘는 곳에서 멈추고 묶음을 중간에서 자르지 않는다", () => {
    render(<Page source={"buy(when=close > open and volume > 0 and value > 0 and (close > high or close < low))\n"} />);
    expect(lines()).toHaveLength(3);
    expect(within(buy()).getByRole("button", { name: "2개 더 보기" })).toBeTruthy();
  });

  test("빼면 그 조건만 빠지고 초점은 다음 줄의 빼기로, 끝 줄이면 앞 줄로 간다. 하나 남으면 빼기가 없다", () => {
    const tuned = vi.fn();
    render(<Page source={"buy(when=close > open and volume > 0 and value > 0)\n"} onTune={tuned} />);
    fireEvent.click(removeButtons()[1]!);
    expect(tuned).toHaveBeenLastCalledWith("buy(when=close > open and value > 0)\n", false);
    expect(document.activeElement).toBe(removeButtons()[1]);
    fireEvent.click(removeButtons()[1]!);
    expect(code()).toBe("buy(when=close > open)\n");
    expect(removeButtons()).toEqual([]);
    expect(document.activeElement).toBe(within(buy()).getByRole("list", { name: "살 조건 목록" }));
  });

  test("옮길 수 없는 줄은 단추이고, 누르면 풀어 읽은 글과 그 줄을 만드는 코드를 보이고 코드 판을 연다", () => {
    const opened = vi.fn();
    render(<Page source={WITH_LOOP} onOpenCode={opened} />);
    fireEvent.click(within(buy()).getByRole("button", { name: "score >= need" }));
    const popover = screen.getByRole("dialog", { name: "조건 코드" });
    expect([...popover.querySelectorAll(".bt-code-lines b")].map((line) => line.textContent)).toEqual(["2", "3", "4", "5", "7"]);
    expect(popover.querySelectorAll(".bt-code-gap")).toHaveLength(1);
    expect(popover.querySelector("p")?.textContent).toMatch(/^0 \+ \(종가가 5봉 전 종가보다 큼이면 1, 아니면 0\).*이 3 이상$/);
    fireEvent.click(within(popover).getByRole("button", { name: "전략 코드에서 고치기" }));
    expect(opened).toHaveBeenCalledWith({ line: 7, col: 10 });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

const columns = (returnPct: number[], barsHeld: number[], reason: number[]) => ({ returnPct, barsHeld, reason, reasons: ["signal", "stop_loss", "take_profit", "trailing_stop", "time_stop", "rebalance"] }) as unknown as BacktestTradeColumns;

const SIZE = { width: 280, height: 212 };
const SCALE = exitScale({ gainMax: 200, lossMax: 50, barsMax: 250 }, SIZE);

const grip = (name: string) => screen.getByRole("slider", { name });

const drag = (name: string, from: { x: number; y: number }, to: { x: number; y: number }[], end: "pointerUp" | "pointerCancel" = "pointerUp") => {
  const handle = grip(name);
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: from.x, clientY: from.y });
  for (const at of to) fireEvent.pointerMove(handle, { pointerId: 1, clientX: at.x, clientY: at.y });
  fireEvent[end](handle, { pointerId: 1 });
  return handle;
};

describe("팔 때", () => {
  test("점은 매매의 수익률과 보유 봉 수 그대로이고 횟수는 판 이유마다 센다", () => {
    render(<Page source={DEFAULT_SOURCE} columns={columns([20, -8, -1.5, 3], [12, 3, 40, 7], [2, 1, 4, 0])} />);
    const sell = screen.getByRole("region", { name: "파는 조건" });
    const path = (dir: string) => sell.querySelector(`.bt-exit-dots[data-dir="${dir}"]`)!.getAttribute("d");
    expect(path("up")).toBe(dotPath([{ pct: 20, bars: 12 }, { pct: 3, bars: 7 }], SCALE));
    expect(path("down")).toBe(dotPath([{ pct: -8, bars: 3 }, { pct: -1.5, bars: 40 }], SCALE));
    expect(sell.querySelector('.bt-exit-note[data-exit="take_profit"]')!.textContent).toBe("익절 20%1번");
    expect(sell.querySelector('.bt-exit-note[data-exit="stop_loss"]')!.textContent).toBe("손절 8%1번");
    expect(sell.querySelector('.bt-exit-note[data-exit="time_stop"]')!.textContent).toBe("40일 뒤시가1번");
    expect(within(sell).getByRole("list", { name: "그 밖의 파는 조건" }).textContent).toContain("1번");
  });

  test("결과가 없으면 점과 횟수 없이 선만 그린다", () => {
    render(<Page source={DEFAULT_SOURCE} />);
    const sell = screen.getByRole("region", { name: "파는 조건" });
    expect(sell.querySelector(".bt-exit-dots")!.getAttribute("d")).toBe("");
    expect(sell.querySelectorAll(".bt-exit-count")).toHaveLength(0);
    expect(within(sell).getAllByRole("slider").map((item) => [item.getAttribute("aria-label"), item.getAttribute("aria-valuenow"), item.getAttribute("aria-orientation")])).toEqual([
      ["익절 선", "20", "vertical"],
      ["손절 선", "8", "vertical"],
      ["최대 보유 선", "40", "horizontal"],
    ]);
  });

  test("손절 선을 아래로 끌면 손실 폭이 커지고 끄는 동안의 변경은 한 번으로 묶는다", () => {
    const tuned = vi.fn();
    render(<Page source={DEFAULT_SOURCE} onTune={tuned} />);
    drag("손절 선", { x: 50, y: SCALE.y(-8) }, [{ x: 50, y: SCALE.y(-10) }, { x: 50, y: SCALE.y(-10) }, { x: 50, y: SCALE.y(-12.5) }]);
    expect(tuned.mock.calls.map(([source, merge]) => [/stop_loss\(([\d.]+)\)/.exec(source as string)![1], merge])).toEqual([["10", false], ["12.5", true]]);
    expect(code()).toContain("stop_loss(12.5)\n");
    expect(code()).toContain("take_profit(20)\n");
    drag("익절 선", { x: 50, y: SCALE.y(20) }, [{ x: 50, y: SCALE.y(30) }], "pointerCancel");
    expect(code()).toContain("take_profit(30)\n");
    fireEvent.pointerMove(grip("익절 선"), { pointerId: 1, clientX: 50, clientY: SCALE.y(50) });
    expect(code()).toContain("take_profit(30)\n");
    drag("최대 보유 선", { x: SCALE.x(40), y: 100 }, [{ x: SCALE.x(20), y: 100 }]);
    expect(code()).toContain("time_stop(20)\n");
  });

  test("화살표는 한 칸, PageUp은 열 칸, Home과 End는 끝까지 값을 바꾼다", () => {
    render(<Page source={DEFAULT_SOURCE} />);
    const press = (key: string) => fireEvent.keyDown(grip("손절 선"), { key });
    press("ArrowUp");
    expect(code()).toContain("stop_loss(8.5)");
    press("ArrowDown");
    press("ArrowDown");
    expect(code()).toContain("stop_loss(7.5)");
    press("PageUp");
    expect(code()).toContain("stop_loss(12.5)");
    press("Home");
    expect(code()).toContain("stop_loss(0.5)");
    press("End");
    expect(code()).toMatch(/stop_loss\(50(\.0)?\)/);
  });

  test("없는 청산은 넣기 단추이고 누르면 처음 값이 코드에 생긴다", () => {
    render(<Page source={"buy(when=close > sma(close, 20))\n"} />);
    expect(screen.queryAllByRole("slider")).toEqual([]);
    for (const [name, written] of [["손절 넣기", "stop_loss(8)"], ["익절 넣기", "take_profit(20)"], ["최대 보유 넣기", "time_stop(40)"], ["트레일링 스톱 넣기", "trailing_stop(12)"]] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(code()).toContain(written);
    }
    expect(screen.getAllByRole("slider")).toHaveLength(3);
  });

  test("param으로 쓴 손절은 그 범위 안에서 바뀐다", () => {
    render(<Page source={'cut = param(8, 5, 15, step=1, label="손절 폭")\nbuy(when=close > open)\nstop_loss(cut)\n'} />);
    expect([grip("손절 선").getAttribute("aria-valuemin"), grip("손절 선").getAttribute("aria-valuemax")]).toEqual(["5", "15"]);
    act(() => void fireEvent.keyDown(grip("손절 선"), { key: "End" }));
    expect(code()).toContain('param(15, 5, 15, step=1, label="손절 폭")');
  });
});

test.each([true, false])("넣을 코드를 분석해 읽히는 때만 넣기를 누를 수 있다: %s", (ok) => {
  const source = "buy(when=close > open)\n";
  const located = read(source);
  render(<RuleSentenceView analysis={script.analyze(source)} located={located} startedFrom={null} current waiting={false} analyze={(text) => (ok ? script.analyze(text) : script.analyze("buy("))} onTune={() => undefined} outcome={null} columns={null} stale={false} onOpenCode={() => undefined} />);
  expect((screen.getByRole("button", { name: "손절 넣기" }) as HTMLButtonElement).disabled).toBe(!ok);
});
