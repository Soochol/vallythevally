// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../../../api/http";
import * as strategiesApi from "../../../api/strategies";
import { installDomShims } from "../../../test/domSetup";
import { MineDialog } from "./MineDialog";
import { useStrategies } from "./useStrategies";

const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });

function Harness({ onOpen }: { onOpen: (source: string) => void }) {
  const strategies = useStrategies("", null, onOpen, true);
  return <MineDialog strategies={strategies} curveOf={() => null} onPin={() => undefined} onRunning={() => undefined} onClose={() => undefined} />;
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
