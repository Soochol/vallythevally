// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { DESKTOP_QUERY } from "../../lib/media";
import type { WatchQuote } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { HeatmapPage } from "./HeatmapPage";

const BOARD = {
  revision: 1,
  order: "rate",
  asOf: 1_794_186_000,
  source: "mine",
  catalog: null,
  themes: [
    {
      id: "semi",
      name: "반도체",
      members: [{ symbol: "005930", name: "삼성전자", price: 102_000, changeRate: 2, tradedMillionWon: 50_000 }],
      missing: [],
      summary: { weightedRate: 2, tradedMillionWon: 50_000, rising: 1, falling: 0, flat: 0, leader: "005930" },
    },
  ],
};

const heldQuote: NonNullable<WatchQuote["quote"]> = { symbol: "005930", price: 109_000, change: 9_000, changeRate: 9, volume: 1, t: 1_794_185_000, source: "realtime", venue: "combined" };

function openHeatmap(path: string, held: Pick<WatchQuote, "stale" | "limited">, quote: Partial<typeof heldQuote> = {}) {
  const row: WatchQuote = { quote: { ...heldQuote, ...quote }, ...held };
  vi.spyOn(quoteBook, "get").mockReturnValue(row);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <HeatmapPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  installDomShims();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === DESKTOP_QUERY, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }));
  useServerModeStore.setState({ kind: "public", marketClosedToday: false });
  stubFetch(({ pathname }) => (pathname === "/api/heatmap/board" ? { body: BOARD } : pathname === "/api/quotes" ? { body: [] } : { body: {} }));
});

resetDomAfterEach();

describe.each([
  ["끊긴", { stale: true, limited: false }],
  ["한도 밖", { stale: true, limited: true }],
])("%s 실시간 값", (_, held) => {
  test("확대한 테마의 지도 칸에서 새 보드 값을 가리지 않는다", async () => {
    const view = openHeatmap("/heatmap?view=board&zoom=semi", held);

    expect(await view.findByRole("button", { name: "삼성전자 +2.00%" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "삼성전자 +9.00%" })).toBeNull();
  });

  test("리스트 줄에서 새 보드 값을 가리지 않는다", async () => {
    const view = openHeatmap("/heatmap?view=list", held);

    expect(await view.findByRole("button", { name: "삼성전자 102,000 +2.00%" })).toBeTruthy();
  });
});

test.each([
  ["조회로 받은 값", { source: "polled", t: BOARD.asOf + 1 }],
  ["보드보다 오래된 체결", { t: BOARD.asOf - 11 }],
] as const)("%s은 새 보드 값을 가리지 않는다", async (_, quote) => {
  const view = openHeatmap("/heatmap?view=board&zoom=semi", { stale: false, limited: false }, quote);

  expect(await view.findByRole("button", { name: "삼성전자 +2.00%" })).toBeTruthy();
});

test("이어지는 실시간 값은 보드 값 위에 보인다", async () => {
  const view = openHeatmap("/heatmap?view=board&zoom=semi", { stale: false, limited: false }, { t: BOARD.asOf + 1 });

  expect(await view.findByRole("button", { name: "삼성전자 +9.00%" })).toBeTruthy();
});
