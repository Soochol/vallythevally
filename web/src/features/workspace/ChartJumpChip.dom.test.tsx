// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { KstDate } from "../../api/generated/KstDate";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { JumpOutcome } from "../../chart/barJump";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import type { JumpBadgeState } from "../../chart/jumpBadge";
import { windowId } from "../../layout/kinds";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TooltipHost } from "../overlay/Tooltip";
import { ChartCalendarTrigger, ChartJumpChip } from "./ChartJumpChip";

interface MockController {
  jumpToDate: ReturnType<typeof vi.fn<(date: KstDate) => Promise<JumpOutcome | "live">>>;
  stepJumpDate: ReturnType<typeof vi.fn<(dir: -1 | 1) => Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }>>>;
  returnToLive: ReturnType<typeof vi.fn<() => void>>;
}

const controllers = vi.hoisted(() => new Map<string, MockController>());

vi.mock("../grid/controllers", () => ({
  controllerFor: (id: string) => controllers.get(id),
}));

const CELL = windowId("cell-0");

const PAST_BADGE: JumpBadgeState = {
  date: "2026-11-05",
  viewingDate: "2026-11-05",
  receiving: false,
  returningToLive: false,
  unadjustedDays: [],
  compareHidden: false,
};

function seedLayoutPeriod(period: Period) {
  useLayoutStore.setState((state) => ({
    ...state,
    layout: {
      ...state.layout,
      windows: [
        {
          id: CELL,
          link: null,
          kind: "chart",
          symbol: "005930" as SymbolCode,
          period,
          chartSettings: SAVED_CHART_BASE_SETTINGS,
        },
      ],
    },
  }));
}

function registerController(): MockController {
  const ctrl: MockController = {
    jumpToDate: vi.fn(async () => "moved"),
    stepJumpDate: vi.fn(async () => ({ date: "2026-11-04", outcome: "moved" })),
    returnToLive: vi.fn(),
  };
  controllers.set(CELL, ctrl);
  return ctrl;
}

beforeEach(() => {
  installDomShims();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-09T10:00:00+09:00"));
  controllers.clear();
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
  seedLayoutPeriod("5m");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("ChartJumpChip", () => {
  test("과거 보기 컨트롤은 전·다음 거래일, 연도·요일 포함 날짜, 수정주가 미반영 표식, 실시간 버튼과 툴팁을 렌더링한다", () => {
    const ctrl = registerController();
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-05",
      viewingDate: "2026-11-03",
      receiving: true,
      returningToLive: false,
      unadjustedDays: ["2026-11-03"],
      compareHidden: true,
    });

    const { container } = render(
      <>
        <ChartJumpChip cellId={CELL} />
        <TooltipHost />
      </>,
    );
    const group = container.querySelector<HTMLElement>(`[data-jump-chip="${CELL}"]`);
    expect(group).not.toBeNull();
    expect(group?.getAttribute("role")).toBe("group");
    expect(group?.getAttribute("aria-label")).toBe("과거 보기 2026-11-05");
    expect(group?.hasAttribute("data-receiving")).toBe(true);
    expect(group?.hasAttribute("data-returning")).toBe(false);
    expect(group?.hasAttribute("data-compare-hidden")).toBe(true);
    expect(group?.hasAttribute("data-unadjusted")).toBe(true);
    expect(group?.querySelector(".chart-jump-chip-dot")).toBeNull();
    expect(group?.querySelector(".chart-jump-live-dot")).toBeNull();
    expect(group?.querySelector(".chart-jump-pill-sep")).toBeNull();
    expect(group?.querySelector(".chart-jump-chip-extra")).toBeNull();

    expect(within(group!).getByRole("button", { name: "전 거래일" })).toBeTruthy();
    const dateBtn = within(group!).getByRole("button", { name: "과거 보기 2026-11-05 · 날짜 선택" });
    expect(dateBtn.querySelector(".chart-jump-rewind-icon")).toBeNull();
    expect(group?.querySelector(".chart-jump-past")?.hasAttribute("data-shown")).toBe(true);
    expect(dateBtn.querySelector(".chart-jump-date-full")?.textContent).toBe("2026-11-05");
    expect(dateBtn.querySelector(".chart-jump-date-short")?.textContent).toBe("26.11.05");
    expect(dateBtn.querySelector(".chart-jump-date-dow")?.textContent).toBe("목");
    expect(dateBtn.querySelector("[data-jump-unadjusted-mark]")?.textContent).toBe("*");
    expect(dateBtn.querySelector("[data-jump-viewing]")?.textContent).toBe("· 11-03");
    expect(dateBtn.textContent).not.toContain("+2");
    expect(within(group!).getByRole("button", { name: "다음 거래일" })).toBeTruthy();
    const liveBtn = within(group!).getByRole("button", { name: "실시간으로 복귀" });
    expect(liveBtn.textContent).toContain("실시간");
    expect(liveBtn.querySelector("svg")).not.toBeNull();
    expect(liveBtn.querySelector(".chart-jump-sync-icon")).toBeNull();

    fireEvent.pointerEnter(group!);
    fireEvent.pointerOver(dateBtn);
    expect(dateBtn.hasAttribute("title")).toBe(false);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerOut(dateBtn);
    expect(dateBtn.hasAttribute("title")).toBe(true);

    fireEvent.pointerDown(dateBtn);
    fireEvent.focus(dateBtn);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerUp(dateBtn);
    fireEvent.blur(dateBtn);

    fireEvent.focus(dateBtn);
    fireEvent.focusIn(dateBtn);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.querySelector(".chart-jump-chip-dot")).toBeNull();
    expect(tooltip.textContent).toContain("과거 보기 · 2026-11-05 (목)");
    expect(tooltip.textContent).toContain("화면 오른쪽 끝 · 2026-11-03");
    expect(tooltip.textContent).toContain("과거 봉 받는 중");
    expect(tooltip.textContent).toContain("비교 종목 숨김");
    expect(tooltip.textContent).toContain("일부 날짜 수정주가 미반영 (2026-11-03)");
    expect(tooltip.textContent).toContain("날짜 클릭: 달력 선택 · 실시간 클릭: 오늘로 복귀");

    fireEvent.blur(dateBtn);
    fireEvent.focusOut(dateBtn);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(within(group!).getByRole("button", { name: "전 거래일" }));
    expect(ctrl.stepJumpDate).toHaveBeenCalledWith(-1);

    fireEvent.click(within(group!).getByRole("button", { name: "다음 거래일" }));
    expect(ctrl.stepJumpDate).toHaveBeenCalledWith(1);

    fireEvent.click(liveBtn);
    expect(ctrl.returnToLive).toHaveBeenCalledTimes(1);
  });

  test("날짜 버튼을 누르면 달력 팝오버가 열리고 주말·미래는 비활성화되며 평일과 오늘(실시간)을 고를 수 있다", () => {
    const ctrl = registerController();
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-05",
      viewingDate: "2026-11-05",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });

    const { container } = render(
      <>
        <ChartJumpChip cellId={CELL} />
        <TooltipHost />
      </>,
    );
    const dateBtn = container.querySelector<HTMLButtonElement>("[data-jump-date]")!;
    expect(dateBtn.querySelector("[data-jump-viewing]")).toBeNull();
    expect(dateBtn.querySelector("[data-jump-unadjusted-mark]")).toBeNull();

    fireEvent.click(dateBtn);
    const dialog = screen.getByRole("dialog", { name: "과거 날짜 선택" });
    expect(dialog.textContent).toContain("2026년 11월");

    const nextMonthBtn = within(dialog).getByRole("button", { name: "다음 달" }) as HTMLButtonElement;
    expect(nextMonthBtn.disabled).toBe(true);

    const saturdayBtn = dialog.querySelector<HTMLButtonElement>('[data-date="2026-11-07"]')!;
    const futureBtn = dialog.querySelector<HTMLButtonElement>('[data-date="2026-11-10"]')!;
    const selectedBtn = dialog.querySelector<HTMLButtonElement>('[data-date="2026-11-05"]')!;
    const weekdayBtn = dialog.querySelector<HTMLButtonElement>('[data-date="2026-11-04"]')!;
    const todayBtn = dialog.querySelector<HTMLButtonElement>('[data-date="2026-11-09"]')!;

    expect(saturdayBtn.disabled).toBe(true);
    expect(futureBtn.disabled).toBe(true);
    expect(selectedBtn.hasAttribute("data-selected")).toBe(true);
    expect(selectedBtn.getAttribute("aria-pressed")).toBe("true");
    expect(todayBtn.hasAttribute("data-today")).toBe(true);
    expect(weekdayBtn.disabled).toBe(false);

    fireEvent.click(within(dialog).getByRole("button", { name: "이전 달" }));
    expect(dialog.textContent).toContain("2026년 10월");
    expect(nextMonthBtn.disabled).toBe(false);
    fireEvent.click(nextMonthBtn);
    expect(dialog.textContent).toContain("2026년 11월");

    fireEvent.click(dialog.querySelector<HTMLButtonElement>('[data-date="2026-11-04"]')!);
    expect(ctrl.jumpToDate).toHaveBeenCalledWith("2026-11-04");
    expect(screen.queryByRole("dialog", { name: "과거 날짜 선택" })).toBeNull();

    fireEvent.click(dateBtn);
    const reopened = screen.getByRole("dialog", { name: "과거 날짜 선택" });
    fireEvent.click(reopened.querySelector<HTMLButtonElement>("[data-jump-cal-today]")!);
    expect(ctrl.jumpToDate).toHaveBeenCalledWith("2026-11-09");
    expect(screen.queryByRole("dialog", { name: "과거 날짜 선택" })).toBeNull();
  });

  test("실시간 분봉과 일봉에서는 ChartJumpChip은 비우고 ChartCalendarTrigger가 달력 팝오버를 연다", () => {
    const ctrl = registerController();
    const { container, unmount } = render(
      <>
        <ChartJumpChip cellId={CELL} />
        <ChartCalendarTrigger cellId={CELL} variant="dock" />
      </>,
    );

    expect(container.querySelector("[data-jump-chip]")).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>(`[data-jump-cal-trigger="${CELL}"]`);
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute("aria-label")).toBe("과거 날짜 선택");
    expect(trigger?.getAttribute("aria-pressed")).toBe("false");
    expect(trigger?.getAttribute("aria-disabled")).toBeNull();

    fireEvent.click(trigger!);
    const dialog = screen.getByRole("dialog", { name: "과거 날짜 선택" });
    fireEvent.click(dialog.querySelector<HTMLButtonElement>('[data-date="2026-11-04"]')!);
    expect(ctrl.jumpToDate).toHaveBeenCalledWith("2026-11-04");
    unmount();

    seedLayoutPeriod("D");
    const daily = render(
      <>
        <ChartJumpChip cellId={CELL} />
        <ChartCalendarTrigger cellId={CELL} variant="window" />
      </>,
    );
    expect(daily.container.querySelector("[data-jump-chip]")).toBeNull();
    const dailyTrigger = daily.container.querySelector<HTMLButtonElement>(`[data-jump-cal-trigger="${CELL}"]`);
    expect(dailyTrigger).not.toBeNull();
    fireEvent.click(dailyTrigger!);
    const dailyDialog = screen.getByRole("dialog", { name: "과거 날짜 선택" });
    fireEvent.click(dailyDialog.querySelector<HTMLButtonElement>('[data-date="2026-11-03"]')!);
    expect(ctrl.jumpToDate).toHaveBeenCalledWith("2026-11-03");
  });

  test("과거 보기 중에는 ChartCalendarTrigger가 눌린 상태이고 달력은 ChartJumpChip 쪽 하나만 열린다", () => {
    registerController();
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-05",
      viewingDate: "2026-11-05",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });
    const { container } = render(
      <>
        <ChartJumpChip cellId={CELL} />
        <ChartCalendarTrigger cellId={CELL} variant="dock" />
      </>,
    );
    const trigger = container.querySelector<HTMLButtonElement>(`[data-jump-cal-trigger="${CELL}"]`)!;
    expect(trigger.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(trigger);
    expect(screen.getAllByRole("dialog", { name: "과거 날짜 선택" })).toHaveLength(1);
  });

  test("실시간 주·월·분기·년에서는 ChartCalendarTrigger가 비활성 상태로 자리를 지키며 눌러도 열리지 않는다", () => {
    for (const period of ["W", "M", "Q", "Y"] as const) {
      seedLayoutPeriod(period);
      const { container, unmount } = render(
        <>
          <ChartJumpChip cellId={CELL} />
          <ChartCalendarTrigger cellId={CELL} variant="dock" />
        </>,
      );
      expect(container.querySelector("[data-jump-chip]")).toBeNull();
      const trigger = container.querySelector<HTMLButtonElement>(`[data-jump-cal-trigger="${CELL}"]`);
      expect(trigger).not.toBeNull();
      expect(trigger?.getAttribute("aria-disabled")).toBe("true");
      expect(trigger?.getAttribute("title")).toBe("분·일봉에서 쓸 수 있습니다");
      expect(trigger?.hasAttribute("aria-pressed")).toBe(false);
      expect(trigger?.hasAttribute("aria-expanded")).toBe(false);
      fireEvent.click(trigger!);
      expect(screen.queryByRole("dialog", { name: "과거 날짜 선택" })).toBeNull();
      unmount();
    }

    seedLayoutPeriod("5m");
    const phone = render(<ChartJumpChip cellId={CELL} variant="phone" />);
    expect(phone.container.querySelector("[data-jump-chip]")).toBeNull();
    expect(phone.container.querySelector("[data-jump-cal-trigger]")).toBeNull();
  });

  test("실시간으로 돌아가는 동안 데스크톱은 고른 면을 실시간 쪽에 두고 휴대폰은 복귀 아이콘을 보인다", () => {
    registerController();
    useJumpBadgeStore.getState().setJumpBadge(CELL, { ...PAST_BADGE, returningToLive: true });
    const desktop = render(<ChartJumpChip cellId={CELL} />);
    const chip = desktop.container.querySelector<HTMLElement>(`[data-jump-chip="${CELL}"]`);
    expect(chip?.hasAttribute("data-returning")).toBe(true);
    expect(chip?.querySelector("[data-shown]")?.hasAttribute("data-jump-live")).toBe(true);
    expect(chip?.querySelector(".chart-jump-sync-icon")).toBeNull();
    desktop.unmount();

    const phone = render(<ChartJumpChip cellId={CELL} variant="phone" />);
    expect(phone.container.querySelector(".chart-jump-rewind-icon")).not.toBeNull();
    expect(phone.container.querySelector(".chart-jump-pill-live .chart-jump-sync-icon")).not.toBeNull();
    expect(phone.container.querySelector(".chart-jump-plate")).toBeNull();
  });

  test("실시간으로 돌아오면 칩은 바로 조작에서 빠지고 면이 옮겨 간 뒤 사라지며 휴대폰은 바로 사라진다", () => {
    registerController();
    useJumpBadgeStore.getState().setJumpBadge(CELL, PAST_BADGE);
    const desktop = render(<ChartJumpChip cellId={CELL} />);
    act(() => { useJumpBadgeStore.getState().setJumpBadge(CELL, null); });
    expect(desktop.container.querySelector("[data-jump-chip]")).toBeNull();
    const leaving = desktop.container.querySelector<HTMLElement>("[data-leaving]");
    expect(leaving?.getAttribute("aria-hidden")).toBe("true");
    expect(leaving?.hasAttribute("inert")).toBe(true);
    expect(leaving?.querySelector("[data-shown]")?.hasAttribute("data-jump-live")).toBe(true);
    act(() => { vi.advanceTimersByTime(340); });
    expect(desktop.container.querySelector(".chart-jump-chip")).toBeNull();
    desktop.unmount();

    useJumpBadgeStore.getState().setJumpBadge(CELL, PAST_BADGE);
    const phone = render(<ChartJumpChip cellId={CELL} variant="phone" />);
    act(() => { useJumpBadgeStore.getState().setJumpBadge(CELL, null); });
    expect(phone.container.querySelector(".chart-jump-chip")).toBeNull();
  });

  test("returningToLive가 true면 전 거래일·날짜·다음 거래일 클릭을 무시한다", () => {
    const ctrl = registerController();
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-05",
      viewingDate: "2026-11-05",
      receiving: false,
      returningToLive: true,
      unadjustedDays: [],
      compareHidden: false,
    });
    const { container } = render(
      <>
        <ChartJumpChip cellId={CELL} />
        <TooltipHost />
      </>,
    );
    const group = container.querySelector<HTMLElement>(`[data-jump-chip="${CELL}"]`)!;
    fireEvent.click(within(group).getByRole("button", { name: "전 거래일" }));
    fireEvent.click(container.querySelector<HTMLButtonElement>("[data-jump-date]")!);
    fireEvent.click(within(group).getByRole("button", { name: "다음 거래일" }));
    expect(ctrl.stepJumpDate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "과거 날짜 선택" })).toBeNull();
  });
});
