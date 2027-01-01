// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import type { GroupNode } from "../../layout/dock/tree";
import { windowId, type WindowId } from "../../layout/kinds";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { blankWindow, chartWindows, closeAvailability, DEFAULT_LAYOUT, useLayoutStore, type WindowState } from "../../stores/layout";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { DockGroup } from "./DockGroup";
import { DockTabGhost } from "./DockTabGhost";
import { WindowHeader } from "./WindowHeader";
import { WindowHeadSlot } from "./windowHeadSlot";

type Host = "window" | "dock";

const CHART = windowId("cell-0");
const SECOND_CHART = windowId("cell-1");
const LAST_CHART_REASON = "차트 창은 하나 이상 있어야 합니다";
const HOSTS: readonly Host[] = ["window", "dock"];
const TAB_INTERACTION = { selectTab: () => {}, keyTab: () => false, pressTab: () => {}, pressGroupHead: () => {}, contextTab: () => {}, grabbed: null, sorting: null };

function seed(extra: readonly WindowState[] = []) {
  const layout = structuredClone(DEFAULT_LAYOUT);
  useLayoutStore.setState({ layout: { ...layout, windows: [...layout.windows, ...extra] }, lockedWindows: [], groupSymbols: {} });
}

const seedKind = (kind: "index_intraday" | "trades" | "book") => {
  const id = windowId(kind);
  seed([blankWindow(id, kind, "a")]);
  return id;
};

const seedSecondChart = () => seed([{ ...chartWindows(DEFAULT_LAYOUT)[0]!, id: SECOND_CHART }]);

const windowOf = (id: WindowId): WindowState => useLayoutStore.getState().layout.windows.find((window) => window.id === id)!;

function HostHead({ host, id }: { host: Host; id: WindowId }) {
  if (host === "window") {
    return (
      <div className="window-frame">
        <WindowHeader window={windowOf(id)} maximized={false} onMaximize={() => {}} alwaysOnTop={false} onToggleAlwaysOnTop={() => {}} />
      </div>
    );
  }
  const group: GroupNode = { kind: "group", id: "g-head", tabs: [id], active: id };
  return <DockGroup group={group} rect={{ x: 0, y: 0, w: 600, h: 400 }} number={1} interaction={TAB_INTERACTION} maximized={false} onToggleMaximize={() => {}} />;
}

function renderHead(host: Host, id: WindowId, body?: ReactNode) {
  const view = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <div data-head-host="">
        <HostHead host={host} id={id} />
      </div>
      {body}
    </QueryClientProvider>,
  );
  const head = view.container.querySelector<HTMLElement>("[data-head-host]")!;
  const labelOf = (button: HTMLButtonElement) => button.getAttribute("aria-label") ?? button.textContent ?? "";
  const tools = [...head.querySelectorAll<HTMLButtonElement>(".window-actions button")].filter((button) => !button.closest(".window-frame-ctl, .dock-restore, .tabbed-single-tab")).map(labelOf);
  const close = head.querySelector<HTMLButtonElement>(host === "window" ? ".window-action[aria-label$=' 닫기']" : ".dock-tab-close")!;
  return { head, tools, close, unmount: view.unmount };
}

function toolsInBothHosts(id: WindowId, body?: ReactNode): Record<Host, readonly string[]> {
  const shown = (host: Host) => {
    const { tools, unmount } = renderHead(host, id, body);
    unmount();
    return tools;
  };
  return { window: shown("window"), dock: shown("dock") };
}

function BodyHead({ id }: { id: WindowId }) {
  return (
    <>
      <WindowHeadSlot windowId={id} slot="badges"><span data-testid="body-badge">본문 배지</span></WindowHeadSlot>
      <WindowHeadSlot windowId={id} slot="tools"><button type="button">본문 설정</button></WindowHeadSlot>
    </>
  );
}

beforeEach(() => {
  installDomShims();
  stubFetch(() => ({ body: {} }));
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
  seed();
});

resetDomAfterEach();

describe("창 머리 도구", () => {
  test("차트 창은 틀과 도킹 탭에 봉 주기·도구 순서를 같게 보인다", async () => {
    const withoutReplay = toolsInBothHosts(CHART);
    expect(withoutReplay.window).toEqual(["분봉", "일", "주", "월", "분기", "년", "과거 날짜 선택", "지표·설정"]);
    expect(withoutReplay.dock).toEqual(withoutReplay.window);

    stubFetch((call) => (call.pathname === "/api/book-replay/access" ? { body: { available: true } } : { body: {} }));
    for (const host of HOSTS) {
      const { head, unmount } = renderHead(host, CHART);
      await waitFor(() => {
        const labels = [...head.querySelectorAll<HTMLButtonElement>(".window-actions button")]
          .filter((button) => !button.closest(".window-frame-ctl, .dock-restore, .tabbed-single-tab"))
          .map((button) => button.getAttribute("aria-label") ?? button.textContent ?? "");
        expect(labels).toEqual(["분봉", "일", "주", "월", "분기", "년", "호가 복기", "과거 날짜 선택", "지표·설정"]);
      });
      unmount();
    }
  });

  test("차트 앞 자리 도구는 창 제목 자리 뒤에 놓이고 오른쪽 동작 묶음 밖이다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CHART, {
      date: "2026-11-05",
      viewingDate: "2026-11-05",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });

    const win = renderHead("window", CHART);
    const winLead = win.head.querySelector<HTMLElement>(".head-lead-tools")!;
    const winTitle = win.head.querySelector<HTMLElement>("[data-head-slot=title]")!;
    const winActions = win.head.querySelector<HTMLElement>(".window-actions")!;
    expect(winLead.querySelector(`[data-jump-chip="${CHART}"]`)).not.toBeNull();
    expect(winLead.closest(".window-actions")).toBeNull();
    expect(winTitle.compareDocumentPosition(winLead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(winLead.compareDocumentPosition(winActions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    win.unmount();

    const dock = renderHead("dock", CHART);
    const dockLead = dock.head.querySelector<HTMLElement>(".head-lead-tools")!;
    const dockTitle = dock.head.querySelector<HTMLElement>("[data-head-slot=title]")!;
    const dockActions = dock.head.querySelector<HTMLElement>(".window-actions")!;
    expect(dockLead.querySelector(`[data-jump-chip="${CHART}"]`)).not.toBeNull();
    expect(dockTitle.compareDocumentPosition(dockLead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dockLead.closest(".dock-tab-scroll")).toBeNull();
    expect(dockLead.closest(".window-actions")).toBeNull();
    expect(dockLead.compareDocumentPosition(dockActions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    dock.unmount();
  });

  test("지수 당일 창은 틀과 도킹 탭에 같은 종목·기간·설정 단추를 보인다", () => {
    const tools = ["종목", "오늘", "5일", "지수 당일 설정"];
    expect(toolsInBothHosts(seedKind("index_intraday"))).toEqual({ window: tools, dock: tools });
  });

  test("머리 도구가 없는 종류는 틀과 탭 어디에도 종류 도구를 두지 않는다", () => {
    expect(toolsInBothHosts(windowId("watchlist"))).toEqual({ window: [], dock: [] });
  });

  test.each(["trades", "book"] as const)("%s 창 본문이 머리로 올린 배지와 도구는 틀과 도킹 탭 모두에 놓인다", (kind) => {
    const id = seedKind(kind);
    for (const host of HOSTS) {
      const { head, tools, unmount } = renderHead(host, id, <BodyHead id={id} />);
      expect(tools).toEqual(["본문 설정"]);
      expect(within(head).getByTestId("body-badge")).toBeTruthy();
      unmount();
    }
  });

  test("조건 검색 창은 본문이 머리로 올린 도구만 틀과 도킹 탭 모두에 놓고 배지는 받지 않는다", () => {
    const id = windowId("screener");
    for (const host of HOSTS) {
      const { head, tools, unmount } = renderHead(host, id, <BodyHead id={id} />);
      expect(tools).toEqual(["본문 설정"]);
      expect(within(head).queryByTestId("body-badge")).toBeNull();
      unmount();
    }
  });

  test("본문 자리를 두지 않은 종류는 본문이 머리로 올린 내용을 받지 않는다", () => {
    for (const host of HOSTS) {
      const { head, unmount } = renderHead(host, windowId("watchlist"), <BodyHead id={windowId("watchlist")} />);
      expect(within(head).queryByTestId("body-badge")).toBeNull();
      expect(within(head).queryByRole("button", { name: "본문 설정" })).toBeNull();
      unmount();
    }
  });
});

describe("같은 종류 창이 둘일 때 이름", () => {
  test("도킹 탭과 끄는 이름표는 번호 없이 보이고 탭·닫기 접근성 이름은 번호로 가른다", () => {
    seedSecondChart();
    const group: GroupNode = { kind: "group", id: "g-head", tabs: [CHART, SECOND_CHART], active: CHART };
    const { container } = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <DockGroup group={group} rect={{ x: 0, y: 0, w: 600, h: 400 }} number={1} interaction={TAB_INTERACTION} maximized={false} onToggleMaximize={() => {}} />
        <DockTabGhost grab={{ window: SECOND_CHART, point: { x: 0, y: 0 } }} />
      </QueryClientProvider>,
    );
    const view = within(container);
    expect(view.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["차트", "차트"]);
    expect(container.querySelector("[data-dock-ghost]")?.textContent).toBe("차트");
    for (const name of ["차트 1", "차트 2"]) {
      expect(view.getByRole("tab", { name })).toBeTruthy();
      expect(view.getByRole("button", { name: `${name} 닫기` })).toBeTruthy();
    }
  });

  test("창 틀 머리 제목은 번호 없이 보이고 닫기 단추 이름은 번호로 가른다", () => {
    const first = windowId("themes");
    const second = windowId("themes-2");
    seed([blankWindow(first, "themes", "a"), blankWindow(second, "themes", "a")]);
    const { head, close } = renderHead("window", second);
    expect(head.querySelector(".window-title")?.textContent).toBe("테마 리더보드");
    expect(close.getAttribute("aria-label")).toBe("테마 리더보드 2 닫기");
  });
});

describe("닫기 가능 여부", () => {
  test("차트 창이 하나뿐이면 그 차트만 이유와 함께 닫을 수 없다", () => {
    const layout = useLayoutStore.getState().layout;
    expect(closeAvailability(layout, windowOf(CHART))).toEqual({ canClose: false, reason: LAST_CHART_REASON });
    expect(closeAvailability(layout, windowOf(windowId("watchlist")))).toEqual({ canClose: true, reason: null });
    seedSecondChart();
    expect(closeAvailability(useLayoutStore.getState().layout, windowOf(CHART))).toEqual({ canClose: true, reason: null });
  });

  test("마지막 차트는 틀과 도킹 탭 모두 같은 이유로 닫기가 막히고 스토어도 닫지 않는다", () => {
    for (const host of HOSTS) {
      const { close, unmount } = renderHead(host, CHART);
      expect(close.disabled).toBe(true);
      expect(close.title).toBe(LAST_CHART_REASON);
      unmount();
    }
    expect(useLayoutStore.getState().closeWindow(CHART)).toBe(false);
  });

  test("차트가 둘이면 틀과 도킹 탭 모두 차트 닫기를 연다", () => {
    seedSecondChart();
    for (const host of HOSTS) {
      const { close, unmount } = renderHead(host, CHART);
      expect(close.disabled).toBe(false);
      expect(close.title).toBe("닫기");
      unmount();
    }
  });
});
