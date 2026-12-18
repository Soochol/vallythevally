// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutSummary } from "../../api/generated/LayoutSummary";
import { ApiRequestError } from "../../api/http";
import { clearLayoutPreviewCache, LAYOUT_PREVIEW_DELAY_MS, useHoveredLayoutPreview } from "./layoutPreviewCache";

const CURRENT_ID = "01900000-0000-7000-8000-000000000001";
const OTHER_ID = "01900000-0000-7000-8000-000000000002";

function makeLayout(id: string, name: string, updatedAt: number, kindCount: number): Layout {
  const extra = Array.from({ length: kindCount - 1 }, (_, i) => ({ id: `book-${i}`, kind: "book" as const, link: null }));
  return {
    id,
    name,
    sync: { crosshair: true, scroll: true, crosshairScope: "all" },
    windows: [
      { id: "cell-0", kind: "chart", link: null, symbol: "005930", venue: "combined", period: "D", chartSettings: {} },
      ...extra,
    ],
    placement: { v: 1, dock: null, canvas: null },
    updatedAt,
    revision: 1,
  };
}

function Harness({ active, target, fetcher }: { active: boolean; target: LayoutSummary | null; fetcher: (id: string, signal?: AbortSignal) => Promise<Layout> }) {
  const preview = useHoveredLayoutPreview({ active, target, currentId: CURRENT_ID, fetcher });
  return (
    <output data-testid="preview">
      {preview.status === "ready" ? `${preview.entry.windows.length}@${preview.entry.updatedAt}` : preview.status}
    </output>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  clearLayoutPreviewCache();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clearLayoutPreviewCache();
});

test("현재 레이아웃은 요청하지 않고 다른 레이아웃은 150ms 뒤에 한 번만 요청해 캐시한다", async () => {
  const fetcher = vi.fn(async (id: string) => makeLayout(id, "스캘핑", 1000, 4));
  const current: LayoutSummary = { id: CURRENT_ID, name: "기본", updatedAt: 900 };
  const other: LayoutSummary = { id: OTHER_ID, name: "스캘핑", updatedAt: 1000 };

  const { rerender } = render(<Harness active target={current} fetcher={fetcher} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS * 2); });
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getByTestId("preview").textContent).toBe("idle");

  rerender(<Harness active target={other} fetcher={fetcher} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS - 10); });
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getByTestId("preview").textContent).toBe("loading");

  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith(OTHER_ID, expect.any(AbortSignal));
  expect(screen.getByTestId("preview").textContent).toBe("4@1000");

  rerender(<Harness active target={current} fetcher={fetcher} />);
  expect(screen.getByTestId("preview").textContent).toBe("idle");

  rerender(<Harness active target={other} fetcher={fetcher} />);
  expect(screen.getByTestId("preview").textContent).toBe("4@1000");
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS * 2); });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("updatedAt이 바뀌면 캐시를 무효화해 다시 받아 온다", async () => {
  let version = 1;
  const fetcher = vi.fn(async (id: string) => makeLayout(id, "스캘핑", version === 1 ? 1000 : 2000, version === 1 ? 3 : 5));
  const { rerender } = render(<Harness active target={{ id: OTHER_ID, name: "스캘핑", updatedAt: 1000 }} fetcher={fetcher} />);

  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(screen.getByTestId("preview").textContent).toBe("3@1000");
  expect(fetcher).toHaveBeenCalledTimes(1);

  version = 2;
  rerender(<Harness active target={{ id: OTHER_ID, name: "스캘핑", updatedAt: 2000 }} fetcher={fetcher} />);
  expect(screen.getByTestId("preview").textContent).toBe("loading");

  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("preview").textContent).toBe("5@2000");
});

test("150ms 전 이탈은 요청을 막고 언마운트는 진행 중인 요청을 취소한다", async () => {
  const signals: AbortSignal[] = [];
  const resolvers: Array<(layout: Layout) => void> = [];
  const fetcher = vi.fn((_id: string, signal?: AbortSignal) => {
    if (signal) signals.push(signal);
    return new Promise<Layout>((resolve) => { resolvers.push(resolve); });
  });

  const { rerender, unmount } = render(<Harness active target={{ id: OTHER_ID, name: "스캘핑", updatedAt: 1000 }} fetcher={fetcher} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS - 30); });
  rerender(<Harness active target={{ id: CURRENT_ID, name: "기본", updatedAt: 900 }} fetcher={fetcher} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS * 2); });
  expect(fetcher).not.toHaveBeenCalled();

  rerender(<Harness active target={{ id: OTHER_ID, name: "스캘핑", updatedAt: 1000 }} fetcher={fetcher} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(signals[0]?.aborted).toBe(false);

  unmount();
  expect(signals[0]?.aborted).toBe(true);
  resolvers[0]?.(makeLayout(OTHER_ID, "스캘핑", 1000, 4));
  await Promise.resolve();
});

test("요청이 실패하면 loading에서 error로 바뀌고 이탈 후 재호버·재열기 재시도 동안 loading을 보인다", async () => {
  let attempt = 0;
  let resolveRetry: ((layout: Layout) => void) | null = null;
  const fetcher = vi.fn((id: string) => {
    attempt += 1;
    if (attempt <= 2) return Promise.reject(new Error("network"));
    return new Promise<Layout>((resolve) => {
      resolveRetry = () => resolve(makeLayout(id, "스캘핑", 1000, 4));
    });
  });
  const other: LayoutSummary = { id: OTHER_ID, name: "스캘핑", updatedAt: 1000 };
  const current: LayoutSummary = { id: CURRENT_ID, name: "기본", updatedAt: 900 };

  const { rerender } = render(<Harness active target={other} fetcher={fetcher} />);
  expect(screen.getByTestId("preview").textContent).toBe("loading");
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("preview").textContent).toBe("error");

  rerender(<Harness active target={current} fetcher={fetcher} />);
  rerender(<Harness active target={other} fetcher={fetcher} />);
  expect(screen.getByTestId("preview").textContent).toBe("loading");
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("preview").textContent).toBe("error");

  rerender(<Harness active={false} target={other} fetcher={fetcher} />);
  rerender(<Harness active target={other} fetcher={fetcher} />);
  expect(screen.getByTestId("preview").textContent).toBe("loading");
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId("preview").textContent).toBe("loading");

  await act(async () => { resolveRetry?.(makeLayout(OTHER_ID, "스캘핑", 1000, 4)); });
  expect(screen.getByTestId("preview").textContent).toBe("4@1000");
});

test("실패 항목에서 다른 항목으로 곧바로 옮겼다가 돌아와도 재시도 동안 loading을 보이고 fetcher 참조 변경만으로는 오류가 깨지지 않는다", async () => {
  const THIRD_ID = "01900000-0000-7000-8000-000000000003";
  let otherAttempts = 0;
  let resolveRetry: ((layout: Layout) => void) | null = null;
  const makeFetcher = () => vi.fn((id: string) => {
    if (id === THIRD_ID) return Promise.resolve(makeLayout(id, "단타", 1000, 2));
    otherAttempts += 1;
    if (otherAttempts === 1) return Promise.reject(new Error("network"));
    return new Promise<Layout>((resolve) => {
      resolveRetry = () => resolve(makeLayout(id, "스캘핑", 1000, 4));
    });
  });
  const fetcher1 = makeFetcher();
  const other: LayoutSummary = { id: OTHER_ID, name: "스캘핑", updatedAt: 1000 };
  const third: LayoutSummary = { id: THIRD_ID, name: "단타", updatedAt: 1000 };

  const { rerender } = render(<Harness active target={other} fetcher={fetcher1} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(screen.getByTestId("preview").textContent).toBe("error");

  const fetcher2 = makeFetcher();
  rerender(<Harness active target={other} fetcher={fetcher2} />);
  expect(screen.getByTestId("preview").textContent).toBe("error");

  rerender(<Harness active target={third} fetcher={fetcher2} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(screen.getByTestId("preview").textContent).toBe("2@1000");

  rerender(<Harness active target={other} fetcher={fetcher2} />);
  expect(screen.getByTestId("preview").textContent).toBe("loading");
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(screen.getByTestId("preview").textContent).toBe("loading");
  await act(async () => { resolveRetry?.(makeLayout(OTHER_ID, "스캘핑", 1000, 4)); });
  expect(screen.getByTestId("preview").textContent).toBe("4@1000");
});

test("429 retryAt 응답은 loading을 유지한 채 재시도해 성공하고 3연속이면 error를 보이며 언마운트 시 중단한다", async () => {
  const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
  let calls = 0;
  const fetcher = vi.fn(async (id: string) => {
    calls += 1;
    if (calls === 1) throw limited();
    return makeLayout(id, "스캘핑", 1000, 4);
  });
  const other: LayoutSummary = { id: OTHER_ID, name: "스캘핑", updatedAt: 1000 };
  const first = render(<Harness active target={other} fetcher={fetcher} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  expect(screen.getByTestId("preview").textContent).toBe("loading");
  await act(async () => { await vi.advanceTimersByTimeAsync(3_500); });
  expect(calls).toBe(2);
  expect(screen.getByTestId("preview").textContent).toBe("4@1000");
  first.unmount();

  clearLayoutPreviewCache();
  let failCalls = 0;
  const failFetcher = vi.fn(async () => {
    failCalls += 1;
    throw limited();
  });
  const second = render(<Harness active target={other} fetcher={failFetcher} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(LAYOUT_PREVIEW_DELAY_MS); });
  for (let i = 0; i < 3; i += 1) {
    await act(async () => { await vi.advanceTimersByTimeAsync(3_500); });
  }
  expect(failCalls).toBe(3);
  expect(screen.getByTestId("preview").textContent).toBe("error");
  second.unmount();
});
