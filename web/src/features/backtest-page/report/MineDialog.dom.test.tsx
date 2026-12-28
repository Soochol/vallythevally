// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../../../api/http";
import { retryDelay, shouldRetry } from "../../../api/retry";
import * as strategiesApi from "../../../api/strategies";
import { installDomShims } from "../../../test/domSetup";
import { leaveTab, returnToTab } from "../../../test/tabReturn";
import { MineDialog } from "./MineDialog";
import { useStrategies } from "./useStrategies";

const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });

function Dialog({ onOpen }: { onOpen: (source: string) => void }) {
  const strategies = useStrategies({ source: "" }, null, (opened) => onOpen(opened.source), true);
  return <MineDialog strategies={strategies} curveOf={() => null} onPin={() => undefined} onRunning={() => undefined} onClose={() => undefined} />;
}

function Harness({ onOpen }: { onOpen: (source: string) => void }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: shouldRetry, retryDelay: (count, error) => retryDelay(count, error), refetchOnWindowFocus: false } } }));
  return (
    <QueryClientProvider client={client}>
      <Dialog onOpen={onOpen} />
    </QueryClientProvider>
  );
}

const settle = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => installDomShims());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("내 전략의 429 다시 읽기", () => {
  test("목록과 전략을 429 뒤에 다시 읽는다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let listFailed = false;
    vi.spyOn(strategiesApi, "fetchStrategies").mockImplementation(async () => {
      if (!listFailed) {
        listFailed = true;
        throw limited();
      }
      return [{ id: "st-1", name: "돌파", lastRun: null, revision: 1, updatedAt: 100, compiles: true }];
    });
    let getCalls = 0;
    vi.spyOn(strategiesApi, "fetchStrategy").mockImplementation(async () => {
      getCalls += 1;
      if (getCalls === 1) throw limited();
      return { id: "st-1", name: "돌파", source: "buy()", lastRun: null, revision: 1, updatedAt: 100 };
    });
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} />);
    await settle(3_500);
    fireEvent.click(screen.getByRole("button", { name: "돌파 열기" }));
    await settle(3_500);
    expect(getCalls).toBe(2);
    expect(onOpen).toHaveBeenCalledWith("buy()");
  });

  test("429가 이어지면 알리고, 닫으면 더 묻지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const list = vi.spyOn(strategiesApi, "fetchStrategies").mockImplementation(async () => {
      throw limited();
    });
    const view = render(<Harness onOpen={() => undefined} />);
    for (let i = 0; i < 4; i += 1) await settle(3_500);
    expect(screen.getByRole("alert").textContent).toContain("한도 초과");
    expect(screen.queryByText("저장한 전략을 읽는 중")).toBeNull();
    expect(screen.queryByRole("status", { name: "저장한 전략을 읽는 중" })).toBeNull();
    expect(screen.queryByLabelText("저장한 전략을 읽는 중")).toBeNull();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    view.unmount();
    const calls = list.mock.calls.length;
    await settle(5_000);
    expect(list.mock.calls.length).toBe(calls);
  });
});

describe("탭으로 돌아올 때", () => {
  const saved = (name: string) => ({ id: "st-1", name, lastRun: null, revision: 1, updatedAt: 100, compiles: true });

  test("다른 탭에서 고친 전략 목록이 한 번의 요청으로 보이고 연 전략의 코드는 다시 읽지 않는다", async () => {
    const list = vi.spyOn(strategiesApi, "fetchStrategies").mockResolvedValue([saved("돌파")]);
    const one = vi.spyOn(strategiesApi, "fetchStrategy");
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} />);
    expect(await screen.findByRole("button", { name: "돌파 열기" })).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const opened = list.mock.calls.length;
    leaveTab();
    list.mockResolvedValue([saved("눌림")]);
    returnToTab();
    expect(await screen.findByRole("button", { name: "눌림 열기" })).toBeTruthy();
    expect(list.mock.calls.length).toBe(opened + 1);
    expect(one).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("다시 읽기에 실패하면 보던 목록을 그대로 두고 알리지 않는다", async () => {
    const list = vi.spyOn(strategiesApi, "fetchStrategies").mockResolvedValue([saved("돌파")]);
    render(<Harness onOpen={() => undefined} />);
    expect(await screen.findByRole("button", { name: "돌파 열기" })).toBeTruthy();
    const opened = list.mock.calls.length;
    list.mockRejectedValue(new ApiRequestError("internal", "저장소 오류"));
    leaveTab();
    returnToTab();
    await waitFor(() => expect(list.mock.calls.length).toBe(opened + 1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByRole("button", { name: "돌파 열기" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("로그인 전이라 거절된 목록은 다시 요청하지 않는다", async () => {
    const list = vi.spyOn(strategiesApi, "fetchStrategies").mockRejectedValue(new ApiRequestError("signed_out", "로그인이 필요합니다"));
    render(<Harness onOpen={() => undefined} />);
    expect((await screen.findByRole("alert")).textContent).toContain("로그인이 필요합니다");
    const opened = list.mock.calls.length;
    leaveTab();
    returnToTab();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(list.mock.calls.length).toBe(opened);
  });
});
