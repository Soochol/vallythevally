// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { CellStatus } from "../../chart/ChartController";
import { DEFAULT_CHART_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useBookReplayStore } from "../../stores/bookReplay";
import type { ChartWindowState } from "../../stores/layout";
import {
  type ActiveTickReplayState,
  DEFAULT_PLAYBACK_PREFS,
  useTickReplayStore,
} from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import type { PlaybackMode, ReplayEngine, ReplayEngineFrame } from "../replay-core/replayEngine";
import type { ReplaySession } from "../replay-core/replayModel";
import { PhoneHeader } from "./PhoneHeader";

function makeCell(symbol: SymbolCode = "005930" as SymbolCode): ChartWindowState {
  return {
    id: windowId("cell-0"),
    link: "a",
    kind: "chart",
    symbol,
    period: "1m",
    chartSettings: DEFAULT_CHART_SETTINGS,
  };
}

const SAMSUNG_INFO: SymbolInfo = {
  code: "005930" as SymbolCode,
  name: "삼성전자",
  market: "kospi",
  kind: "common",
  nxtEnabled: true,
};

const KOSPI_INFO: SymbolInfo = {
  code: "IDX:001" as SymbolCode,
  name: "코스피",
  market: "kospi",
  kind: "index",
  nxtEnabled: false,
};

const READY_STATUS: CellStatus = {
  kind: "ready",
  latest: { t: 1_764_032_520, o: 71_000, h: 71_500, l: 70_900, c: 71_400, v: 450 },
  prev: { t: 1_764_032_460, o: 71_000, h: 71_200, l: 70_900, c: 71_100, v: 900 },
  isCurrent: true,
  olderError: null,
  olderLoading: false,
  intradayEnd: false,
};

function renderPhoneHeader(options: {
  readonly symbol?: SymbolCode;
  readonly info?: SymbolInfo;
  readonly available?: boolean;
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  if (options.available !== undefined) {
    client.setQueryData(["book-replay", "access"], { available: options.available });
  }
  const cell = makeCell(options.symbol);
  const info = options.info ?? SAMSUNG_INFO;
  return render(
    <QueryClientProvider client={client}>
      <PhoneHeader cell={cell} info={info} status={READY_STATUS} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "local" });
  useUiStore.getState().setBookReplay(false);
  useBookReplayStore.getState().clear();
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("PhoneHeader 호가 복기 진입 버튼", () => {
  test("일반 종목이고 복기 가능할 때 호가 복기 버튼을 표시하고 클릭 시 탐색 툴바로 모핑한다", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 44, 44)] as unknown as DOMRectList);

    renderPhoneHeader({ available: true });

    const toggle = screen.getByTestId("phone-replay-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("호가 복기");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).not.toBe(toggle);
    expect(screen.queryByRole("toolbar", { name: "호가 복기 툴바" })).toBeNull();

    fireEvent.click(toggle);

    expect(useUiStore.getState().prefs.bookReplay).toBe(true);
    const toolbar = screen.getByRole("toolbar", { name: "호가 복기 툴바" });
    expect(toolbar.getAttribute("data-mode")).toBe("explore");
    expect(document.activeElement).toBe(toolbar);
    expect(toggle.getAttribute("aria-hidden")).toBe("true");
    expect(toggle.getAttribute("tabindex")).toBe("-1");
  });

  test("지수 종목에서는 호가 버튼과 호가 복기 버튼을 모두 숨긴다", () => {
    renderPhoneHeader({ symbol: "IDX:001" as SymbolCode, info: KOSPI_INFO, available: true });

    expect(screen.queryByTestId("phone-replay-toggle")).toBeNull();
    expect(screen.queryByRole("button", { name: "호가" })).toBeNull();
  });

  test("공개 모드에서도 호가 버튼과 호가 복기 버튼을 보인다", () => {
    useServerModeStore.setState({ kind: "public" });

    renderPhoneHeader({ available: true });

    expect(screen.getByTestId("phone-replay-toggle")).toBeTruthy();
    expect(screen.getByRole("button", { name: "호가" })).toBeTruthy();
  });

  test("복기 권한이 없으면 호가 복기 버튼을 숨긴다", () => {
    renderPhoneHeader({ available: false });

    expect(screen.queryByTestId("phone-replay-toggle")).toBeNull();
    expect(screen.getByRole("button", { name: "호가" })).toBeTruthy();
  });

  test("탐색 툴바를 닫으면 bookReplay가 꺼지고 포커스가 호가 복기 버튼으로 돌아온다", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 44, 44)] as unknown as DOMRectList);

    renderPhoneHeader({ available: true });

    const toggle = screen.getByTestId("phone-replay-toggle");
    fireEvent.click(toggle);

    const toolbar = screen.getByRole("toolbar", { name: "호가 복기 툴바" });
    expect(document.activeElement).toBe(toolbar);

    fireEvent.click(screen.getByTestId("explore-replay-exit"));

    expect(useUiStore.getState().prefs.bookReplay).toBe(false);
    expect(screen.queryByRole("toolbar", { name: "호가 복기 툴바" })).toBeNull();
    expect(toggle.getAttribute("aria-hidden")).toBeNull();
    expect(toggle.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(toggle);
  });

  test("폰 탐색과 틱 재생은 같은 재생 버튼·인라인 방식·스텝퍼를 유지하고 팝오버를 쓰지 않는다", () => {
    const setMode = vi.fn<(mode: PlaybackMode) => void>();
    const togglePlay = vi.fn();
    const fakeEngine = {
      subscribeFrame(listener: (frame: ReplayEngineFrame) => void) {
        listener({
          cursorMs: (9 * 3600 + 2 * 60 + 13) * 1_000,
          playing: false,
          buffering: false,
          inGap: false,
          singlePrice: false,
        } as ReplayEngineFrame);
        return () => {};
      },
      setMode,
      togglePlay,
      dispose: vi.fn(),
    } as unknown as ReplayEngine;

    renderPhoneHeader({ available: true });
    fireEvent.click(screen.getByTestId("phone-replay-toggle"));

    const playInExplore = screen.getByTestId("tick-replay-play");
    expect(playInExplore.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByTestId("tick-replay-speed-trigger")).toBeNull();
    expect(screen.getByTestId("tick-replay-speed-value").textContent).toBe("1x");

    fireEvent.click(screen.getByTestId("tick-replay-speed-up"));
    expect(screen.getByTestId("tick-replay-speed-value").textContent).toBe("2x");

    const activeTick: ActiveTickReplayState = {
      kind: "active",
      runId: 1,
      target: {
        cellId: windowId("cell-0"),
        symbol: "005930" as SymbolCode,
        link: "a",
        date: "20261125",
        start: { kind: "atSec", sec: 9 * 3600 + 2 * 60 + 13 },
        autoPlay: false,
      },
      load: { kind: "ready" },
      session: { sessionStartSec: 8 * 3600, sessionEndSec: 20 * 3600 } as ReplaySession,
      engine: fakeEngine,
      isArchive: false,
      control: {
        playing: false,
        buffering: false,
        mode: { kind: "time", speed: 2, skipIdleMs: null },
        activeSecond: 9 * 3600 + 2 * 60 + 13,
        loadedSpanCount: 1,
      },
    };
    act(() => {
      useTickReplayStore.setState({ state: activeTick });
    });

    expect(screen.getByTestId("tick-replay-play")).toBe(playInExplore);
    expect(playInExplore.hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("tick-replay-clock").textContent).toBe("09:02:13");
    expect(screen.getByTestId("tick-replay-skip-idle")).toBeTruthy();

    fireEvent.click(playInExplore);
    expect(togglePlay).toHaveBeenCalledTimes(1);
  });
});
