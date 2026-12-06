// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { OpenWindowsMenu } from "./OpenWindowsMenu";

const chart = windowId("cell-0");
const watchlist = windowId("watchlist");
const screener = windowId("screener");

type Canvas = { rects: Record<string, { x: number; y: number; w: number; h: number }>; order: ReturnType<typeof windowId>[]; alwaysOnTop?: ReturnType<typeof windowId>[] };
const overlapping: { v: 1; dock: null; canvas: Canvas } = {
  v: 1 as const,
  dock: null,
  canvas: {
    rects: {
      [chart]: { x: 0.05, y: 0.05, w: 0.5, h: 0.6 },
      [watchlist]: { x: 0.05, y: 0.05, w: 0.5, h: 0.6 },
      [screener]: { x: 0.72, y: 0.05, w: 0.25, h: 0.6 },
    },
    order: [chart, watchlist, screener],
  },
};

function seed(placement: typeof overlapping = overlapping) {
  useLayoutStore.getState().load({ ...DEFAULT_LAYOUT, windows: DEFAULT_LAYOUT.windows.filter((w) => [chart, watchlist, screener].includes(w.id)), placement });
  useLayoutStore.getState().setCanvasArea(workArea(1280, 720));
}

beforeEach(() => {
  if (!HTMLElement.prototype.showPopover) HTMLElement.prototype.showPopover = function () { this.setAttribute("data-popover-open", ""); };
  if (!HTMLElement.prototype.hidePopover) HTMLElement.prototype.hidePopover = function () { this.removeAttribute("data-popover-open"); };
  stubFetch(() => undefined);
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, layoutMode: "canvas" } }));
  seed();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("칩은 열린 창 수와 가려진 창 수를 접근성 이름으로 알린다", () => {
  renderWithProviders(<OpenWindowsMenu />);
  expect(screen.getByRole("button", { name: "열린 창 3, 가려진 창 1" }).textContent).toContain("3");
});

test("가려지지 않으면 칩에 경고가 없다", () => {
  seed({ ...overlapping, canvas: { ...overlapping.canvas, rects: { ...overlapping.canvas.rects, [watchlist]: { x: 0.6, y: 0.7, w: 0.1, h: 0.1 } } } });
  renderWithProviders(<OpenWindowsMenu />);
  expect(screen.getByRole("button", { name: "열린 창 3" })).toBeTruthy();
});

test("행을 누르면 가려진 창이 일반 층 맨 위로 올라가고 팝오버가 닫힌다", async () => {
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "차트" }));
  expect(useLayoutStore.getState().layout.placement.canvas?.order.at(-1)).toBe(chart);
  expect(screen.queryByRole("dialog", { name: "열린 창" })).toBeNull();
});

test("Shift+클릭은 팝오버를 열어 둔다", async () => {
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "차트" }), { shiftKey: true });
  expect(screen.getByRole("dialog", { name: "열린 창" })).toBeTruthy();
});

test("핀 창이 덮은 창을 올리면 항상 위 창 아래임을 알린다", async () => {
  seed({ ...overlapping, canvas: { ...overlapping.canvas, order: [chart, screener, watchlist], alwaysOnTop: [watchlist] } });
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "차트" }));
  const canvas = useLayoutStore.getState().layout.placement.canvas!;
  expect(canvas.order.at(-1)).toBe(watchlist);
  expect(canvas.order.indexOf(chart)).toBeGreaterThan(canvas.order.indexOf(screener));
  expect(await screen.findByText(/맨 위로 \(항상 위 창 아래\)/)).toBeTruthy();
});

test("핀 단추는 항상 위를 바꾸고 마지막 차트의 닫기는 막힌다", async () => {
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "관심종목 항상 위" }));
  expect(useLayoutStore.getState().layout.placement.canvas?.alwaysOnTop).toEqual([watchlist]);
  const closeChart = within(dialog).getByRole("button", { name: "차트 닫기" }) as HTMLButtonElement;
  expect(closeChart.disabled).toBe(true);
});

test("가지런히 놓기는 겹침 수를 보이고 누르면 팝오버를 닫는다", async () => {
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });
  const tidy = within(dialog).getByRole("button", { name: /^가지런히 놓기/ });
  expect(tidy.textContent).toContain("겹침 1");
  await act(async () => { fireEvent.click(tidy); });
  expect(screen.queryByRole("dialog", { name: "열린 창" })).toBeNull();
});

test("도킹에서는 가지런히 놓기가 비활성이고 핀 단추가 없다", async () => {
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, layoutMode: "dock" } }));
  useLayoutStore.getState().setCanvasArea(null);
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 \d/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });
  expect((within(dialog).getByRole("button", { name: /^가지런히 놓기/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(within(dialog).queryByRole("button", { name: /항상 위/ })).toBeNull();
});

test("행의 닫기 단추로 창을 닫으면 포커스가 이웃 행으로 옮겨진다", async () => {
  vi.useFakeTimers();
  try {
    renderWithProviders(<OpenWindowsMenu />);
    fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
    const dialog = screen.getByRole("dialog", { name: "열린 창" });
    const closeWatchlist = within(dialog).getByRole("button", { name: "관심종목 닫기" });
    closeWatchlist.focus();
    expect(document.activeElement).toBe(closeWatchlist);

    await act(async () => {
      fireEvent.click(closeWatchlist);
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(within(dialog).queryByRole("button", { name: "관심종목 닫기" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect((document.activeElement as HTMLElement).hasAttribute("data-open-window-main")).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("머리에 개수를, 꼬리에 Shift 안내를 두고 일부 가려진 줄은 퍼센트 풍선말과 aria-describedby를 연결한다", async () => {
  seed({
    ...overlapping,
    canvas: {
      ...overlapping.canvas,
      rects: {
        ...overlapping.canvas.rects,
        [watchlist]: { x: 0.3, y: 0.05, w: 0.4, h: 0.6 },
      },
    },
  });
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });

  expect(dialog.querySelector(".ow-head")?.textContent).toContain("열린 창");
  expect(dialog.querySelector(".ow-head")?.textContent).toContain("3 / 50");
  expect(dialog.querySelector(".ow-foot")?.textContent).toContain("Shift");
  expect(dialog.querySelector(".ow-foot")?.textContent).toContain("누른 채 고르면 열어 둠");

  const chartRow = dialog.querySelector<HTMLElement>(`[data-window-row="${chart}"]`);
  expect(chartRow?.getAttribute("title")).toMatch(/^가려짐 \d+%$/);

  const chartBtn = within(dialog).getByRole("button", { name: "차트" });
  const describedBy = (chartBtn.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  const describedText = describedBy.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  expect(describedText).toContain("일부 가려짐");

  const linkDot = chartRow?.querySelector<HTMLElement>(".ow-link[data-link]");
  expect(linkDot?.getAttribute("title")).toBe("연동 색");
  expect(dialog.querySelector(".ow-hint kbd")?.getAttribute("data-variant")).toBe("box");
});

test("항상 위 고정 상태도 행 단추의 aria-describedby로 전달된다", async () => {
  seed({ ...overlapping, canvas: { ...overlapping.canvas, alwaysOnTop: [watchlist] } });
  renderWithProviders(<OpenWindowsMenu />);
  fireEvent.click(screen.getByRole("button", { name: /^열린 창 3/ }));
  const dialog = await screen.findByRole("dialog", { name: "열린 창" });

  const watchBtn = within(dialog).getByRole("button", { name: "관심종목" });
  const describedBy = (watchBtn.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  const describedText = describedBy.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  expect(describedText).toContain("항상 위");
});
