// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import heatmapPageCss from "./heatmapPage.css?raw";
import tokensCss from "../../styles/tokens.css?raw";
import type { HeatmapSection } from "./HeatmapPage";
import { HeatmapList } from "./HeatmapList";
import { DEFAULT_SETTINGS } from "./settings";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { DESKTOP_QUERY, TOUCH_QUERY } from "../../lib/media";

function stubMedia(matches: (query: string) => boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

const SECTIONS: readonly HeatmapSection[] = [
  {
    key: "semi",
    title: "반도체",
    symbols: ["005930"],
    theme: {
      id: "semi",
      name: "반도체",
      members: [{ symbol: "005930", name: "삼성전자", price: 70000, changeRate: 1.5, tradedMillionWon: 50000 }],
      missing: [],
      summary: { weightedRate: 1.5, tradedMillionWon: 50000, rising: 1, falling: 0, flat: 0, leader: "005930" },
    },
  },
];

beforeEach(() => {
  installDomShims();
});

resetDomAfterEach();

describe("HeatmapList F9 태블릿 터치 메뉴 & F14 스택 순서", () => {
  test("F9: 태블릿 터치 환경(desktop=true, hover:none/pointer:coarse)에서도 행 메뉴 버튼이 노출되고 종목 빼기가 동작한다", () => {
    stubMedia((q) => q === DESKTOP_QUERY || q === TOUCH_QUERY);
    const removeSymbol = vi.fn();
    const client = new QueryClient();
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <HeatmapList
            sections={SECTIONS}
            settings={DEFAULT_SETTINGS}
            names={new Map([["005930", "삼성전자"]])}
            themes={[{ id: "semi", name: "반도체", symbols: ["005930"] }]}
            query=""
            onZoom={() => {}}
            edit={{
              saveState: "idle",
              isEditingBusy: false,
              justCreatedId: null,
              clearJustCreated: () => {},
              create: () => ({ ok: true, id: "new" }),
              rename: () => ({ ok: true }),
              removeTheme: () => {},
              reorderTheme: () => {},
              addSymbol: () => {},
              removeSymbol,
              reorderSymbol: () => {},
              transferStock: () => {},
              importFromWatchlist: () => [],
              importFromCatalog: () => ({ mode: "add-new", added: [], updated: [], skipped: [], overThemeLimit: [] }),
              applyCatalogAutoUpdate: async (transform) => ({ ok: true, saved: false, result: transform([]).result }),
              revertCatalogAutoUpdate: async () => ({ ok: true, saved: false }),
            }}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const moreBtn = screen.getByRole("button", { name: "삼성전자 메뉴" });
    fireEvent.click(moreBtn);
    const removeItem = screen.getByRole("menuitem", { name: /빼기/ });
    fireEvent.click(removeItem);
    expect(removeSymbol).toHaveBeenCalledWith("semi", "005930", "삼성전자");
    client.clear();
  });

  test("F14: heatmapPage.css에서 .hm-list-add-drop z-index는 .hm-sticky-head(--z-chrome=20)보다 낮다", () => {
    const chromeMatch = /--z-chrome:\s*(\d+)/.exec(tokensCss);
    const dropMatch = /\.hm-list-add-drop\s*\{[^}]*z-index:\s*var\(--([\w-]+)\)/.exec(heatmapPageCss);
    expect(chromeMatch).not.toBeNull();
    expect(dropMatch).not.toBeNull();
    const dropLevel = new RegExp(`--${dropMatch![1]}:\\s*(\\d+)`).exec(tokensCss);
    expect(dropLevel).not.toBeNull();
    expect(Number(dropLevel![1])).toBeLessThan(Number(chromeMatch![1]));
    expect(heatmapPageCss).toContain(".hm-sticky-head { position: sticky; top: 0; z-index: var(--z-chrome);");
  });
});
