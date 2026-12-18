// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../../api/http";
import * as strategiesApi from "../../api/strategies";
import { StrategyDrawer } from "./StrategyDrawer";

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("StrategyDrawer 429 retry", () => {
  test("retries fetchStrategies and fetchStrategy on 429, shows alert after 3 consecutive 429s, and aborts on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let listCalls = 0;
    vi.spyOn(strategiesApi, "fetchStrategies").mockImplementation(async () => {
      listCalls += 1;
      if (listCalls === 1) throw limited();
      return [{ id: "st-1", name: "돌파", lastRun: null, revision: 1, updatedAt: 100, compiles: true }];
    });
    let getCalls = 0;
    vi.spyOn(strategiesApi, "fetchStrategy").mockImplementation(async () => {
      getCalls += 1;
      if (getCalls === 1) throw limited();
      return { id: "st-1", name: "돌파", source: "buy()", lastRun: null, revision: 1, updatedAt: 100 };
    });

    const onOpen = vi.fn();
    const view = render(
      <StrategyDrawer source="" result={null} onOpen={onOpen} onPin={() => {}} onRunning={() => {}} saver={{ current: null }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(listCalls).toBe(2);
    expect(screen.getByText("돌파")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "돌파 열기" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(getCalls).toBe(2);
    expect(onOpen).toHaveBeenCalledWith("buy()");
    view.unmount();

    let failCalls = 0;
    vi.spyOn(strategiesApi, "fetchStrategies").mockImplementation(async () => {
      failCalls += 1;
      throw limited();
    });
    const view2 = render(
      <StrategyDrawer source="" result={null} onOpen={() => {}} onPin={() => {}} onRunning={() => {}} saver={{ current: null }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
    }
    expect(failCalls).toBe(3);
    expect(screen.getByRole("alert").textContent).toContain("한도 초과");
    view2.unmount();

    let abortCalls = 0;
    vi.spyOn(strategiesApi, "fetchStrategies").mockImplementation(async () => {
      abortCalls += 1;
      throw limited();
    });
    const view3 = render(
      <StrategyDrawer source="" result={null} onOpen={() => {}} onPin={() => {}} onRunning={() => {}} saver={{ current: null }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
    await act(async () => {
      await Promise.resolve();
    });
    view3.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(abortCalls).toBe(1);
  });
});
