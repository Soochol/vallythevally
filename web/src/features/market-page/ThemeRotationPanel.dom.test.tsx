// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as http from "../../api/http";
import { ApiRequestError } from "../../api/http";
import * as marketOverview from "../../session/marketOverview";
import { useSelectionStore } from "../../stores/selection";
import * as sendSymbol from "../pages/sendSymbol";
import { ThemeRotationPanel } from "./ThemeRotationPanel";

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

function stubThemes() {
  vi.spyOn(marketOverview, "useMarketThemes").mockReturnValue({
    data: {
      themes: {
        status: "ok",
        value: [{ code: "t1", name: "반도체", stockCount: 2, changeRate: 3.5, periodReturn: 3.5, rising: 2, falling: 0, leaders: ["삼성전자", "SK하이닉스"] }],
      },
    },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as never);
}

describe("ThemeRotationPanel 429 retry", () => {
  test("retries openLeader on 429, shows toast after 3 consecutive 429s, and aborts on unmount or new click", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stubThemes();
    const send = vi.fn();
    vi.spyOn(sendSymbol, "useSendSymbol").mockReturnValue(send);
    const toast = vi.spyOn(useSelectionStore.getState(), "showToast").mockImplementation(() => {});

    let calls = 0;
    const signals: unknown[] = [];
    vi.spyOn(http, "getJson").mockImplementation(async (_url, signal) => {
      calls += 1;
      signals.push(signal);
      if (calls === 1) throw limited();
      return [{ code: "005930", name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true }];
    });

    const view = render(<ThemeRotationPanel enabled />);
    fireEvent.click(screen.getByRole("button", { name: "삼성전자" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(toast).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(calls).toBe(2);
    expect(signals).toEqual([undefined, undefined]);
    expect(send).toHaveBeenCalledWith({ code: "005930", name: "삼성전자" });
    expect(toast).not.toHaveBeenCalled();

    let failCalls = 0;
    vi.spyOn(http, "getJson").mockImplementation(async () => {
      failCalls += 1;
      throw limited();
    });
    fireEvent.click(screen.getByRole("button", { name: "SK하이닉스" }));
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
    }
    expect(failCalls).toBe(3);
    expect(toast).toHaveBeenCalledWith("종목 정보를 찾지 못했습니다");

    send.mockClear();
    let resolveFirst: ((rows: unknown[]) => void) | undefined;
    const raceSignals: unknown[] = [];
    vi.spyOn(http, "getJson").mockImplementation((url, signal) => {
      raceSignals.push(signal);
      if (url.includes(encodeURIComponent("삼성전자"))) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve([{ code: "000660", name: "SK하이닉스", kind: "stock", market: "kospi", nxtEnabled: true }]);
    });
    fireEvent.click(screen.getByRole("button", { name: "삼성전자" }));
    fireEvent.click(screen.getByRole("button", { name: "SK하이닉스" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(raceSignals).toEqual([undefined, undefined]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ code: "000660", name: "SK하이닉스" });
    await act(async () => {
      resolveFirst?.([{ code: "005930", name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true }]);
      await Promise.resolve();
    });
    expect(send).toHaveBeenCalledTimes(1);

    let reclickCalls = 0;
    vi.spyOn(http, "getJson").mockImplementation(async (url) => {
      if (url.includes(encodeURIComponent("삼성전자"))) {
        reclickCalls += 1;
        throw limited();
      }
      return [{ code: "000660", name: "SK하이닉스", kind: "stock", market: "kospi", nxtEnabled: true }];
    });
    fireEvent.click(screen.getByRole("button", { name: "삼성전자" }));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "SK하이닉스" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(reclickCalls).toBe(1);

    let abortCalls = 0;
    vi.spyOn(http, "getJson").mockImplementation(async () => {
      abortCalls += 1;
      throw limited();
    });
    fireEvent.click(screen.getByRole("button", { name: "삼성전자" }));
    await act(async () => {
      await Promise.resolve();
    });
    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(abortCalls).toBe(1);
  });
});
