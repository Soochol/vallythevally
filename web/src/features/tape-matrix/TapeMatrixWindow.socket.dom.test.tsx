// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "../../api/generated/ClientMessage";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import type { TapeCell } from "../../layout/windows/tapeMatrixConfig";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { createTestQueryClient, installMockWebSocket, renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TapeMatrixWindow } from "./TapeMatrixWindow";

const winId = windowId("tm-socket");
const SAMSUNG: SymbolInfo = { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true };
const HYNIX: SymbolInfo = { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true };

beforeEach(() => {
  installDomShims();
  vi.stubGlobal("IntersectionObserver", undefined);
  stubFetch(({ pathname }) => {
    const match = /^\/api\/symbols\/([^/]+)$/.exec(pathname);
    const info = [SAMSUNG, HYNIX].find((item) => item.code === match?.[1]);
    return info ? { body: info } : { status: 404, body: {} };
  });
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
});

afterEach(() => {
  marketSocket.stop();
  vi.unstubAllGlobals();
});

resetDomAfterEach();

function mountWith(cells: readonly TapeCell[]) {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: winId, link: null, kind: "tape_matrix", grid: { cols: 3, rows: 2, cells } },
    ],
  });
  const socket = installMockWebSocket(marketSocket);
  const client = createTestQueryClient();
  client.setQueryData(["symbol", SAMSUNG.code], SAMSUNG);
  client.setQueryData(["symbol", HYNIX.code], HYNIX);
  renderWithProviders(<TapeMatrixWindow id={winId} />, { client });
  return socket;
}

const bookSubs = (sent: readonly ClientMessage[]) =>
  sent.flatMap((message) => (message.type === "subscribe_feed" && message.kind === "book" ? [`${message.symbol}:${message.venue ?? "combined"}`] : []));
const watchedSymbols = (sent: readonly ClientMessage[]) => sent.filter((message) => message.type === "watch").at(-1)?.symbols ?? [];

describe("호가 칸의 서버 구독", () => {
  it("같은 종목·거래소를 여러 칸에 넣어도 실시간 자리를 요청하는 종목과 호가 구독 대상은 하나씩이다", async () => {
    const socket = mountWith([{ symbol: "005930" }, { symbol: "005930" }, { symbol: "005930" }, { symbol: "000660" }]);
    await waitFor(() => expect(watchedSymbols(socket.sent)).toEqual(expect.arrayContaining(["005930", "000660"])));
    expect([...watchedSymbols(socket.sent)].sort()).toEqual(["000660", "005930"]);
    await waitFor(() => expect(new Set(bookSubs(socket.sent))).toEqual(new Set(["005930:combined", "000660:combined"])));
  });
});
