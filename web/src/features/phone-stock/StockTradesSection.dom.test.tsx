// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { BookReplayTradesDay } from "../../api/generated/BookReplayTradesDay";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { useTickReplayStore } from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { StockTradesSection } from "./StockTradesSection";

const CODE = "005930" as SymbolCode;
const CELL = windowId("phone-stock-chart");
const unixKst = (isoDate: string, clock: string) => Date.parse(`${isoDate}T${clock}+09:00`) / 1000;
const secAt = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;

const CONNECTED_LINK: KiwoomLinkStatus = {
  environment: "real",
  state: "connected",
  atStart: "connects",
  keySource: "file",
  appKeyTail: "7Z2D",
  credentialId: null,
  tokenExpiresAt: null,
  message: "연결됨",
  problem: null,
  step: null,
  retryAt: null,
  needsAcknowledgement: false,
  registeredIp: null,
  realtimeRegistered: 1,
  symbolCount: 100,
};

afterEach(() => {
  useBookReplayStore.getState().clear();
  useTickReplayStore.getState().stop();
  useServerClock.setState({ serverTimeOrigin: null });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useKiwoomLinkStore.setState({ status: null });
  marketSocket.stop();
});

resetDomAfterEach();

test("F37: 복기 모드에서 고래만 보기는 useTradesReplay에 minWon을 넘겨 200건 상한 밖 고래 체결을 복원한다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, bookReplay: true } });
  const bar = barInterval(unixKst("2026-11-09", "09:00:00"), "5m");
  useBookReplayStore.getState().point(CODE, bar, 71_000, CELL);

  const trades: BookReplayTradesDay["trades"] = [
    [secAt(9, 0, 10), 71_500, 200, 1, 1],
    ...Array.from(
      { length: 210 },
      (_, i): BookReplayTradesDay["trades"][number] => [secAt(9, 0, 11) + i, 71_000, 1, 1, 1],
    ),
  ];
  const replayDay: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: 70_000,
    nxtEnabled: true,
    gaps: [],
    trades,
  };

  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/days`) return { body: { days: ["20261109"] } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/trades-day`) return { body: replayDay };
    if (call.pathname === `/api/symbols/${CODE}/trades`) return { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } };
    return undefined;
  });

  renderWithProviders(<StockTradesSection cellId={CELL} code={CODE} liveActive previousClose={70_000} />);

  await waitFor(() => {
    expect(screen.getByTestId("phone-book-trades")).toBeTruthy();
  });
  expect(screen.queryByText("71,500")).toBeNull();

  const toggle = screen.getByRole("button", { name: "고래만 보기" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(toggle);

  await waitFor(() => {
    expect(screen.getByText("71,500")).toBeTruthy();
  });
  expect(screen.getByText("고래 1,430만")).toBeTruthy();
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
});

test("F37: 고래만 보기 결과가 0건이어도 토글 버튼이 남아 필터를 해제할 수 있다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [
            { time: "10:30:05", price: 70_100, quantity: 2, exchange: "krx" },
            { time: "10:30:02", price: 70_000, quantity: -1, exchange: "krx" },
          ],
          skippedRows: 0,
        },
      };
    }
    return undefined;
  });

  renderWithProviders(<StockTradesSection cellId={CELL} code={CODE} liveActive previousClose={70_000} />);

  await waitFor(() => {
    expect(screen.getByText("70,100")).toBeTruthy();
  });

  const toggle = screen.getByRole("button", { name: "고래만 보기" });
  fireEvent.click(toggle);

  expect(screen.getByText("1천만 원 이상 체결이 없습니다")).toBeTruthy();
  const stillMountedToggle = screen.getByRole("button", { name: "고래만 보기" });
  expect(stillMountedToggle.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(stillMountedToggle);
  expect(stillMountedToggle.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByText("70,100")).toBeTruthy();
});
