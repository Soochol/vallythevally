// @vitest-environment happy-dom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PatternBar } from "../../api/generated/PatternBar";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { PatternSimilarResponse } from "../../api/generated/PatternSimilarResponse";
import type { SimilarPatternSummary } from "../../api/generated/SimilarPatternSummary";
import { ApiRequestError } from "../../api/http";
import * as api from "../../api/similarPatterns";
import { useServerModeStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import { installDomShims } from "../../test/domSetup";
import { leaveTab, returnToTab } from "../../test/tabReturn";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useAccountStore } from "../../stores/account";
import { useSimilarStore } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "../../stores/similarExplain";
import { SimilarChartHeadTools } from "./SimilarChartHeadTools";
import { SimilarNavBar } from "./SimilarNavBar";
import { SimilarWindow } from "./SimilarWindow";
import { useSimilarLibraryStore } from "./libraryStore";
import { useSimilarHotkeys } from "./useSimilarHotkeys";

const sampleBar: PatternBar = {
  date: "2026-11-06",
  open: 59000,
  high: 60500,
  low: 58800,
  close: 60200,
  volume: 1500000,
  ma5: 59500,
  ma20: 58000,
  ma60: 55000,
  atr20: 1100,
  vma20: 1000000,
};

function sampleResponse(): PatternSimilarResponse {
  return {
    generation: 3,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 3,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
      ],
      bars: [sampleBar, sampleBar, sampleBar],
      coreStartIndex: 0,
    },
    scanned: { total: 100, passedFrame: 10, aboveMinScore: 0 },
    matches: [],
    elapsedMs: 4,
    cached: false,
  };
}

describe("SimilarWindow lastRef auto-restore retry", () => {
  const simId = windowId("sim-restore");

  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    const base = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.setState({
      layout: {
        ...base,
        id: "lay-restore-test",
        windows: [
          ...base.windows,
          {
            id: simId,
            link: "a",
            kind: "similar",
            lastRef: { code: "005930", start: "2026-11-02", end: "2026-11-06" },
            filters: DEFAULT_SIMILAR_FILTERS,
          },
        ],
      },
    });
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("retries lastRef auto-restore after an initial 409 conflict without self-cancelling", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    const searchSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockResolvedValueOnce(sampleResponse());

    render(<SimilarWindow id={simId} />);

    await waitFor(
      () => {
        expect(searchSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId("similar-ref-card")).toBeTruthy();
      },
      { timeout: 2000 },
    );
  });

  it("does not cancel a manual search started during the 409 backoff window", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    let resolveManual!: (v: PatternSimilarResponse) => void;
    const searchSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockImplementationOnce(() => new Promise((r) => { resolveManual = r; }));

    render(<SimilarWindow id={simId} />);
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));

    const manual = useSimilarStore.getState().searchByBars(simId, {
      code: "000660",
      start: "2026-11-02",
      end: "2026-11-06",
    });
    await new Promise((r) => setTimeout(r, 380));
    expect(searchSpy).toHaveBeenCalledTimes(2);
    resolveManual(sampleResponse());
    await manual;
    expect(useSimilarStore.getState().windows[simId]?.session).not.toBeNull();
  });

  it("recovers from an initial 409 conflict under StrictMode double-mount", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    const strictSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockResolvedValueOnce(sampleResponse());

    render(
      <StrictMode>
        <SimilarWindow id={simId} />
      </StrictMode>,
    );
    await waitFor(
      () => {
        expect(strictSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId("similar-ref-card")).toBeTruthy();
      },
      { timeout: 2000 },
    );
  });
});

function makeMatchItem(code: string, name: string, end: string, score: number): PatternMatchItem {
  return {
    code,
    name,
    start: "2026-09-07",
    end,
    score,
    components: { body: score, tail: score - 2, gap: score - 4, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: [sampleBar, sampleBar, sampleBar],
    coreStartIndex: 0,
  };
}

function HotkeysHost() {
  useSimilarHotkeys(true);
  return null;
}

describe("similar link isolation in UI and hotkeys", () => {
  const simId = windowId("sim-link-dom");
  const chartA = windowId("cell-0");
  const chartB = windowId("cell-b");
  const chartOff = windowId("cell-off");

  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    const base = structuredClone(DEFAULT_LAYOUT);
    const chartTemplate = base.windows.find((w) => w.kind === "chart")!;
    useLayoutStore.setState({
      layout: {
        ...base,
        id: "lay-link-dom",
        windows: [
          { ...chartTemplate, id: chartA, link: "a" as const, symbol: "005930" },
          { ...chartTemplate, id: chartB, link: "b" as const, symbol: "005930" },
          { ...chartTemplate, id: chartOff, link: null, symbol: "005930" },
          { id: simId, link: "a" as const, kind: "similar" as const },
        ],
      },
      lockedWindows: [],
      groupSymbols: {},
    });
    useSelectionStore.setState({ activeCell: chartA, hoveredCell: null, dialog: null, chartPop: null, toast: null });
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("clears chart head tools and nav bar and prevents spreading when similar window is switched to link=null", async () => {
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({
      ...sampleResponse(),
      matches: [
        makeMatchItem("000660", "SK하이닉스", "2026-09-11", 88),
        makeMatchItem("035420", "NAVER", "2026-08-14", 81),
      ],
    });
    await useSimilarStore.getState().searchByBars(simId, {
      code: "005930",
      start: "2026-11-02",
      end: "2026-11-06",
    });
    useSimilarStore.getState().selectCase(simId, "000660@2026-09-11", chartA);

    render(
      <div>
        <div data-testid="cell-a">
          <SimilarChartHeadTools cellId={chartA} />
          <SimilarNavBar cellId={chartA} />
        </div>
        <div data-testid="cell-b">
          <SimilarChartHeadTools cellId={chartB} />
          <SimilarNavBar cellId={chartB} />
        </div>
        <div data-testid="cell-off">
          <SimilarChartHeadTools cellId={chartOff} />
          <SimilarNavBar cellId={chartOff} />
        </div>
      </div>,
    );

    expect(screen.getByTestId("cell-a").querySelector('[data-testid="chart-similar-select-toggle"]')).not.toBeNull();
    expect(screen.getByTestId("cell-a").querySelector('[data-testid="similar-nav-bar"]')).not.toBeNull();
    expect(screen.getByTestId("cell-b").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-off").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();

    act(() => {
      useLayoutStore.setState((s) => ({
        layout: {
          ...s.layout,
          windows: s.layout.windows.map((w) => (w.id === simId ? { ...w, link: null } : w)),
        },
      }));
    });

    expect(screen.getByTestId("cell-a").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-a").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
    expect(screen.getByTestId("cell-b").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-b").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
    expect(screen.getByTestId("cell-off").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-off").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
  });

  it("does not intercept [, ], B, or Escape hotkeys for stale nav on unlinked or different-color charts", async () => {
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({
      ...sampleResponse(),
      matches: [
        makeMatchItem("000660", "SK하이닉스", "2026-09-11", 88),
        makeMatchItem("035420", "NAVER", "2026-08-14", 81),
      ],
    });
    await useSimilarStore.getState().searchByBars(simId, {
      code: "005930",
      start: "2026-11-02",
      end: "2026-11-06",
    });

    render(<HotkeysHost />);

    const dispatchKey = (key: string) => {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      window.dispatchEvent(ev);
      return ev;
    };

    const session = useSimilarStore.getState().windows[simId]!.session!;
    useSelectionStore.setState({ activeCell: chartB });
    useSimilarStore.setState({
      windows: {
        [simId]: {
          session: { ...session, cursorKey: "000660@2026-09-11" },
          history: [],
          nav: { kind: "case", key: "000660@2026-09-11", cellId: chartB },
          status: "idle",
          error: null,
          retryAt: null,
        },
      },
    });

    expect(dispatchKey("]").defaultPrevented).toBe(false);
    expect(dispatchKey("[").defaultPrevented).toBe(false);
    expect(dispatchKey("b").defaultPrevented).toBe(false);
    expect(dispatchKey("Escape").defaultPrevented).toBe(false);
    expect(useSimilarStore.getState().windows[simId]?.session?.bookmarks).toEqual([]);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "case",
      key: "000660@2026-09-11",
      cellId: chartB,
    });

    useSelectionStore.setState({ activeCell: chartOff });
    useSimilarStore.setState({
      windows: {
        [simId]: {
          session: { ...session, cursorKey: "000660@2026-09-11" },
          history: [],
          nav: { kind: "free", resume: { kind: "case", key: "000660@2026-09-11" }, cellId: chartOff },
          status: "idle",
          error: null,
          retryAt: null,
        },
      },
    });
    expect(dispatchKey("Escape").defaultPrevented).toBe(false);

    useSelectionStore.setState({ activeCell: chartA });
    useSimilarStore.setState({
      windows: {
        [simId]: {
          session: { ...session, cursorKey: "000660@2026-09-11" },
          history: [],
          nav: { kind: "case", key: "000660@2026-09-11", cellId: chartA },
          status: "idle",
          error: null,
          retryAt: null,
        },
      },
    });
    expect(dispatchKey("]").defaultPrevented).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.session?.cursorKey).toBe("035420@2026-08-14");
    expect(dispatchKey("b").defaultPrevented).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.session?.bookmarks).toEqual(["035420@2026-08-14"]);
    expect(dispatchKey("Escape").defaultPrevented).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({ kind: "ref" });
  });
});

describe("SimilarWindow list and cards", () => {
  const simId = windowId("sim-ux");
  const chartA = windowId("cell-0");

  function weakerLastBar(): PatternBar {
    return { ...sampleBar, open: 60200, close: 59000, high: 60400, low: 58900 };
  }

  function matchWithDifferentLastBar(code: string, name: string, end: string, score: number): PatternMatchItem {
    return { ...makeMatchItem(code, name, end, score), bars: [sampleBar, sampleBar, weakerLastBar()] };
  }

  async function renderWithSession(filters = DEFAULT_SIMILAR_FILTERS) {
    const base = structuredClone(DEFAULT_LAYOUT);
    const chartTemplate = base.windows.find((w) => w.kind === "chart")!;
    useLayoutStore.setState({
      layout: {
        ...base,
        id: "lay-ux",
        windows: [
          { ...chartTemplate, id: chartA, link: "a" as const, symbol: "005930" },
          { id: simId, link: "a" as const, kind: "similar" as const, filters },
        ],
      },
      lockedWindows: [],
      groupSymbols: {},
    });
    useSelectionStore.setState({ activeCell: chartA, hoveredCell: null, dialog: null, chartPop: null, toast: null });
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({
      ...sampleResponse(),
      scanned: { total: 12480, passedFrame: 420, aboveMinScore: 3 },
      elapsedMs: 7,
      matches: [
        makeMatchItem("000660", "SK하이닉스", "2026-09-11", 91.2),
        matchWithDifferentLastBar("005380", "현대차", "2026-09-04", 88),
        matchWithDifferentLastBar("035420", "NAVER", "2026-08-14", 86),
      ],
    });
    await useSimilarStore.getState().searchByBars(simId, { code: "005930", start: "2026-11-02", end: "2026-11-06" }, { filters });
    return render(<SimilarWindow id={simId} />);
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    installDomShims();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("moves to a case on click and arrow keys without opening any expanded panel", async () => {
    await renderWithSession();
    const rows = screen.getAllByTestId("similar-match-row");
    expect(rows).toHaveLength(3);

    fireEvent.click(rows[1]!);
    expect(screen.queryByTestId("similar-row-expand")).toBeNull();
    expect(useSimilarStore.getState().windows[simId]?.session?.cursorKey).toBe("005380@2026-09-04");
    expect(screen.getAllByTestId("similar-match-row")[1]!.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(screen.getByTestId("similar-window"), { key: "ArrowDown" });
    expect(screen.queryByTestId("similar-row-expand")).toBeNull();
    expect(useSimilarStore.getState().windows[simId]?.session?.cursorKey).toBe("035420@2026-08-14");

    fireEvent.keyDown(screen.getByTestId("similar-window"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByTestId("similar-window"), { key: "Enter" });
    expect(screen.queryByTestId("similar-row-expand")).toBeNull();
    expect(useSimilarStore.getState().windows[simId]?.session?.cursorKey).toBe("005380@2026-09-04");
  });

  it("does not open a tooltip when a result row is hovered", async () => {
    await renderWithSession();
    vi.useFakeTimers();
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(screen.queryByTestId("similar-row-tip")).toBeNull();
    fireEvent.pointerEnter(screen.getAllByTestId("similar-match-row")[0]!);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(screen.queryByTestId("similar-row-tip")).toBeNull();
  });

  it("drops the bottom position line and the toolbar hint and puts a shortcut help button in the toolbar", async () => {
    await renderWithSession();
    const win = screen.getByTestId("similar-window");
    expect(win.textContent).not.toContain("차트에서 구간 고르기");
    expect(screen.queryByTestId("similar-footer-pos")).toBeNull();
    expect(win.textContent).not.toMatch(/\d+ \/ \d+/);
    const help = screen.getByTestId("similar-help-btn");
    expect(help.closest(".sim-toolbar")).not.toBeNull();
    expect(screen.queryByTestId("similar-shortcut-help")).toBeNull();
    fireEvent.click(help);
    expect(await screen.findByTestId("similar-shortcut-help")).toBeTruthy();
  });

  it("shows the reference card as a name line plus one summary line with details in tooltips", async () => {
    await renderWithSession();
    const card = screen.getByTestId("similar-ref-card");
    expect(card.textContent).toContain("삼성전자");
    expect(card.textContent).not.toContain("005930");
    const summary = within(card).getByTestId("similar-ref-summary");
    expect(summary.textContent).toBe("26.11.02–11.06 · 3봉 · 정배열 · 종가 5·20선 위");
    expect(summary.getAttribute("title")).toContain("정배열 5>20>60");
    expect(summary.getAttribute("title")).toContain("20선 ↗");
    expect(summary.getAttribute("title")).toContain("→");
    expect(within(card).queryByTestId("similar-ref-flow")).toBeNull();
    expect(within(card).queryByTestId("similar-prev-search")).toBeNull();
  });

  it("offers the previous search as an icon button with a tooltip and an accessible name", async () => {
    await renderWithSession();
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({ ...sampleResponse(), matches: [] });
    await useSimilarStore.getState().searchByBars(simId, { code: "000660", start: "2026-11-02", end: "2026-11-06" });
    const button = await screen.findByTestId("similar-prev-search");
    expect(button.textContent).toBe("");
    expect(button.getAttribute("title")).toBe("이전 검색으로 되돌아가기");
    expect(button.getAttribute("aria-label")).toBe("이전 검색으로 되돌아가기");
  });

  it("shows the result count as N건 with the scanned range and elapsed time in a tooltip", async () => {
    await renderWithSession();
    const count = screen.getByTestId("similar-result-count");
    expect(count.textContent).toBe("3건");
    expect(count.getAttribute("title")).toBe("12,480곳 중 420곳 비교 · 7ms");
  });

  it("renders plain score numbers with strong emphasis only from 90, and one-factor reasons with start dates", async () => {
    await renderWithSession();
    const rows = screen.getAllByTestId("similar-match-row");
    expect(document.querySelector(".sim-score-bar")).toBeNull();
    const scores = rows.map((row) => row.querySelector(".sim-score")!);
    expect(scores.map((el) => el.textContent)).toEqual(["91", "88", "86"]);
    expect(scores.map((el) => el.hasAttribute("data-strong"))).toEqual([true, false, false]);
    expect(rows[0]!.querySelector(".sim-row-reason")!.textContent).toBe("마지막 봉까지 같음");
    expect(rows[1]!.querySelector(".sim-row-reason")!.textContent).toBe("몸통 88");
    expect(rows[0]!.querySelector(".sim-row-date")!.textContent).toBe("26.09.07");
  });

  it("opens detail conditions as a popover with a changed-count badge without moving the list", async () => {
    await renderWithSession({ ...DEFAULT_SIMILAR_FILTERS, vol: "spike", scope: "self" });
    const toggle = screen.getByTestId("similar-detail-toggle");
    expect(toggle.textContent).toContain("조건");
    expect(toggle.textContent).not.toContain("상세 필터");
    expect(screen.getByTestId("similar-detail-badge").textContent).toBe("2");
    const list = screen.getByTestId("similar-match-list");
    const topBefore = list.getBoundingClientRect().top;
    expect(screen.queryByTestId("similar-detail-panel")).toBeNull();

    fireEvent.click(toggle);
    const panel = await screen.findByTestId("similar-detail-panel");
    expect(panel.hasAttribute("popover")).toBe(true);
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(within(panel).getByTestId("similar-vol-spike")).toBeTruthy();
    expect(list.getBoundingClientRect().top).toBe(topBefore);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });
});

describe("SimilarWindow 탭으로 돌아올 때", () => {
  const summary = (id: string, name: string): SimilarPatternSummary => ({
    id,
    name,
    memo: "",
    tags: [],
    code: "005930",
    stockName: "삼성전자",
    start: "2026-11-02",
    end: "2026-11-06",
    barCount: 3,
    frame: sampleResponse().reference.frame,
    bars: [sampleBar, sampleBar, sampleBar],
    coreStartIndex: 0,
    filters: DEFAULT_SIMILAR_FILTERS,
    bookmarkCount: 0,
    snapshotCount: 0,
    savedLastDay: "2026-11-06",
    revision: 1,
    updatedAt: 1,
  });
  const names = () => useSimilarLibraryStore.getState().accountItems.map((item) => item.summary.name);
  const windows = [windowId("sim-return-1"), windowId("sim-return-2")] as const;

  beforeEach(() => {
    vi.restoreAllMocks();
    installDomShims();
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
    useSimilarLibraryStore.setState({ accountItems: [], localItems: [], deletingKeys: [] });
  });

  afterEach(() => {
    cleanup();
    useServerModeStore.setState({ kind: "local" });
    useAccountStore.setState({ status: null });
  });

  it("창이 둘이어도 다른 탭에서 고친 목록을 한 번의 요청으로 보이고, 창을 닫으면 요청하지 않는다", async () => {
    const list = vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([summary("a", "처음")]);
    const view = render(<>{windows.map((id) => <SimilarWindow key={id} id={id} />)}</>);
    await waitFor(() => expect(names()).toEqual(["처음"]));
    fireEvent.click(screen.getAllByTestId("similar-library-trigger")[0]!);
    expect(await screen.findByText("처음")).toBeTruthy();
    await waitFor(() => expect(useSimilarLibraryStore.getState().loading).toBe(false));

    const opened = list.mock.calls.length;
    leaveTab();
    list.mockResolvedValue([summary("a", "고친 이름"), summary("b", "새 패턴")]);
    returnToTab();
    expect(await screen.findByText("고친 이름")).toBeTruthy();
    expect(screen.getByText("새 패턴")).toBeTruthy();
    expect(list.mock.calls.length).toBe(opened + 1);

    view.unmount();
    leaveTab();
    returnToTab();
    expect(list.mock.calls.length).toBe(opened + 1);
  });

  it("로그인 전이면 돌아와도 요청하지 않는다", async () => {
    useServerModeStore.setState({ kind: "public" });
    const list = vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    render(<SimilarWindow id={windows[0]} />);
    leaveTab();
    returnToTab();
    await waitFor(() => expect(useSimilarLibraryStore.getState().loading).toBe(false));
    expect(list).not.toHaveBeenCalled();
  });

  it.each([["지우기 전에", false], ["지운 뒤에", true]])("지우는 중에 돌아와 받은 옛 목록이 %s 도착해도 지운 패턴을 되살리지 않는다", async (_, deleteFirst) => {
    vi.spyOn(api, "fetchSimilarPattern").mockRejectedValue(new ApiRequestError("not_found", "없음"));
    const list = vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([summary("a", "지울 패턴"), summary("b", "남는 패턴")]);
    let finishDelete = () => {};
    vi.spyOn(api, "deleteSimilarPattern").mockImplementation(() => new Promise<void>((resolve) => { finishDelete = resolve; }));
    render(<SimilarWindow id={windows[0]} />);
    await waitFor(() => expect(names()).toEqual(["지울 패턴", "남는 패턴"]));

    let finishRead = () => {};
    list.mockImplementation(() => new Promise((resolve) => { finishRead = () => resolve([summary("a", "지울 패턴"), summary("b", "남는 패턴")]); }));
    const deleting = useSimilarLibraryStore.getState().deleteWithUndo("a", "account");
    await waitFor(() => expect(names()).toEqual(["남는 패턴"]));
    leaveTab();
    returnToTab();
    await act(async () => {
      if (deleteFirst) {
        finishDelete();
        await deleting;
        finishRead();
      } else {
        finishRead();
        await new Promise((resolve) => setTimeout(resolve, 0));
        finishDelete();
        await deleting;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(names()).toEqual(["남는 패턴"]);
  });
});
