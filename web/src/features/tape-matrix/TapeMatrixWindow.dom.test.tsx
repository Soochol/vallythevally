// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { WindowId } from "../../layout/kinds";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { EMPTY_BOOK } from "../book/bookModel";
import type { BookFeed } from "../book/useBookFeed";

const feeds = new Map<string, BookFeed>();

vi.mock("../book/useBookFeed", () => ({
  useBookFeed: (code: string) =>
    feeds.get(code) ?? {
      book: EMPTY_BOOK,
      afterHours: null,
      lastPrice: null,
      previousClose: null,
      dayPrices: { open: null, high: null, low: null },
      connected: true,
      rejected: null,
      snapshotFailed: false,
      retry: () => {},
    },
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: (code: string) => ({ data: { code, name: `종목-${code}` } }),
  useSymbolSearch: () => ({ data: { rows: [] } }),
  symbolInfoQuery: (code: string) => ({ queryKey: ["symbol", code], queryFn: async () => ({ code, name: `종목-${code}` }) }),
}));

import { saveTapeMatrixConfig, TapeMatrixWindow } from "./TapeMatrixWindow";

const winId = "tm-dom" as WindowId;

beforeEach(() => {
  installDomShims();
  feeds.clear();
  localStorage.clear();
});

resetDomAfterEach();

test("호가 미니 그리드 카드는 스냅숏 실패·실시간 끊김·구독 거절·대기 상태를 각각 구분해 표시한다", () => {
  const retry = vi.fn();
  const base: BookFeed = {
    book: EMPTY_BOOK,
    afterHours: null,
    lastPrice: null,
    previousClose: null,
    dayPrices: { open: null, high: null, low: null },
    connected: true,
    rejected: null,
    snapshotFailed: false,
    retry,
  };
  feeds.set("005930", { ...base, snapshotFailed: true });
  feeds.set("000660", { ...base, connected: false });
  feeds.set("035420", { ...base, rejected: "kiwoom_unavailable" });
  feeds.set("035720", base);

  saveTapeMatrixConfig(winId, { cols: "2", symbols: ["005930", "000660", "035420", "035720"] });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  const errorCard = screen.getByTestId("tape-card-005930");
  expect(errorCard.textContent).toContain("받지 못했습니다");
  fireEvent.click(errorCard.querySelector("button.btn")!);
  expect(retry).toHaveBeenCalledTimes(1);

  expect(screen.getByTestId("tape-card-000660").textContent).toContain("실시간 끊김");
  expect(screen.getByTestId("tape-card-035420").textContent).toContain("실시간 호가 서버에 연결할 수 없습니다");
  expect(screen.getByTestId("tape-card-035720").textContent).toContain("호가 대기 중");
});
