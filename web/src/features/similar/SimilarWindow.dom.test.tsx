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
  const AFTER_THE_RESTORE_RETRY_MS = 1_000;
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
    useSimilarStore.setState({ windows: {} });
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
        expect(screen.getByTestId("similar-stage")).toBeTruthy();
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

    vi.useFakeTimers();
    render(<SimilarWindow id={simId} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(searchSpy).toHaveBeenCalledTimes(1);

    const manual = useSimilarStore.getState().searchByBars(simId, {
      code: "000660",
      start: "2026-11-02",
      end: "2026-11-06",
    });
    await act(() => vi.advanceTimersByTimeAsync(AFTER_THE_RESTORE_RETRY_MS));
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
        expect(screen.getByTestId("similar-stage")).toBeTruthy();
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
    useSimilarStore.setState({ windows: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("clears the nav bar and prevents spreading when similar window is switched to link=null", async () => {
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
          <SimilarNavBar cellId={chartA} />
        </div>
        <div data-testid="cell-b">
          <SimilarNavBar cellId={chartB} />
        </div>
        <div data-testid="cell-off">
          <SimilarNavBar cellId={chartOff} />
        </div>
      </div>,
    );

    expect(screen.getByTestId("cell-a").querySelector('[data-testid="similar-nav-bar"]')).not.toBeNull();

    act(() => {
      useLayoutStore.setState((s) => ({
        layout: {
          ...s.layout,
          windows: s.layout.windows.map((w) => (w.id === simId ? { ...w, link: null } : w)),
        },
      }));
    });

    expect(screen.getByTestId("cell-a").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
    expect(screen.getByTestId("cell-b").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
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
      const ev = new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true });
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

    expect(dispatchKey("j").defaultPrevented).toBe(false);
    expect(dispatchKey("k").defaultPrevented).toBe(false);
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
    expect(dispatchKey("j").defaultPrevented).toBe(true);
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
    useSimilarStore.setState({ windows: {} });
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

  const stageCase = () => screen.getByTestId("similar-stage").getAttribute("data-shown-case");

  it("keeps the overlaid case while rows are pointed at and changes it on click", async () => {
    await renderWithSession();
    expect(stageCase()).toBe("000660@2026-09-11");
    const target = screen.getAllByTestId("similar-match-row")[2]!;
    fireEvent.pointerEnter(target);
    expect(stageCase()).toBe("000660@2026-09-11");
    expect(target.hasAttribute("data-shown")).toBe(false);
    await act(async () => void fireEvent.click(target));
    expect(stageCase()).toBe("035420@2026-08-14");
    expect(screen.getByTestId("similar-stage").textContent).toBe("NAVER26.09.07닮음 86");
    expect(screen.getAllByTestId("similar-match-row")[2]!.hasAttribute("data-shown")).toBe(true);
  });

  it("draws the reference behind and the case in front", async () => {
    await renderWithSession();
    const kinds = [...screen.getByTestId("similar-stage").querySelectorAll("[data-kind]")].map((group) => group.getAttribute("data-kind"));
    expect(kinds).toEqual(["reference", "before", "case"]);
  });

  it("opens the shared shortcut sheet at the similar group with ?", async () => {
    await renderWithSession();
    fireEvent.keyDown(screen.getByTestId("similar-window"), { key: "?" });
    expect(useSelectionStore.getState().dialog).toEqual({ kind: "hotkey-sheet", group: "similar" });
  });

  it("names the shape in one trigger and shows only plain scores and counts", async () => {
    await renderWithSession();
    expect(screen.getByTestId("similar-library-trigger").textContent).toBe("삼성전자 3봉");
    const count = screen.getByTestId("similar-result-count");
    expect(count.textContent).toBe("3곳");
    expect(count.getAttribute("title")).toBe("12,480곳 중 420곳 비교 · 7ms");
    const rows = screen.getAllByTestId("similar-match-row");
    expect(rows.map((row) => row.querySelector(".sim-score")!.textContent)).toEqual(["91", "88", "86"]);
    expect(rows.every((row) => row.querySelector(".sim-row-thumb") !== null)).toBe(true);
    expect(rows[0]!.querySelector(".sim-row-date")!.textContent).toBe("26.09.07");
  });

  it("offers earlier searches as shapes to pick again", async () => {
    await renderWithSession();
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({ ...sampleResponse(), matches: [] });
    await act(async () => void (await useSimilarStore.getState().searchByBars(simId, { code: "000660", start: "2026-11-02", end: "2026-11-06" })));
    fireEvent.click(screen.getByTestId("similar-library-trigger"));
    fireEvent.click(await screen.findByTestId("similar-history-resume-0"));
    expect(screen.queryByTestId("similar-library-popover")).toBeNull();
    expect(screen.getAllByTestId("similar-match-row")).toHaveLength(3);
  });

  it("fades the rows a condition would drop while it is pointed at, and searches only on click", async () => {
    await renderWithSession({ ...DEFAULT_SIMILAR_FILTERS, vol: "spike", scope: "all" });
    const toggle = screen.getByTestId("similar-detail-toggle");
    expect(screen.getByTestId("similar-detail-badge").textContent).toBe("1");
    fireEvent.click(toggle);
    const panel = await screen.findByTestId("similar-detail-panel");
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const leaving = () => screen.getAllByTestId("similar-match-row").filter((row) => row.hasAttribute("data-leaving")).length;
    const selfOnly = within(panel).getByTestId("similar-scope-self");
    expect(leaving()).toBe(0);
    fireEvent.pointerEnter(selfOnly);
    expect(leaving()).toBe(3);
    fireEvent.pointerLeave(selfOnly);
    expect(leaving()).toBe(0);
    fireEvent.click(selfOnly);
    expect(screen.getByTestId("similar-detail-badge").textContent).toBe("2");
  });

  it("saves on the first press and keeps later edits of the name when the drop closes", async () => {
    await renderWithSession();
    const save = vi.spyOn(api, "saveSimilarPattern").mockImplementation(async (input) => ({ ...input, updatedAt: 1 }));
    fireEvent.click(screen.getByTestId("similar-save-btn"));
    const name = await screen.findByTestId("similar-save-name");
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("similar-save-btn").textContent).toBe("저장됨");

    fireEvent.change(name, { target: { value: "눌림 뒤 양봉" } });
    await act(async () => void fireEvent.keyDown(name, { key: "Enter" }));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0]).toMatchObject({ id: save.mock.calls[0]![0].id, name: "눌림 뒤 양봉" });
    expect(screen.queryByTestId("similar-save-drop")).toBeNull();
    expect(screen.getByTestId("similar-library-trigger").textContent).toBe("눌림 뒤 양봉");
  });

  it("does not send anything again when the drop closes without edits", async () => {
    await renderWithSession();
    const save = vi.spyOn(api, "saveSimilarPattern").mockImplementation(async (input) => ({ ...input, updatedAt: 1 }));
    fireEvent.click(screen.getByTestId("similar-save-btn"));
    const name = await screen.findByTestId("similar-save-name");
    await act(async () => void fireEvent.keyDown(name, { key: "Enter" }));
    expect(save).toHaveBeenCalledTimes(1);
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
    useSimilarStore.setState({ windows: {} });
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
    expect(await screen.findAllByText("처음")).toHaveLength(2);
    await waitFor(() => expect(useSimilarLibraryStore.getState().loading).toBe(false));

    const opened = list.mock.calls.length;
    leaveTab();
    list.mockResolvedValue([summary("a", "고친 이름"), summary("b", "새 패턴")]);
    returnToTab();
    expect(await screen.findAllByText("고친 이름")).toHaveLength(2);
    expect(screen.getAllByText("새 패턴")).toHaveLength(2);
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