// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import type { RankingRequest } from "../../api/generated/RankingRequest";
import type { RankingRow } from "../../api/generated/RankingRow";
import { windowId } from "../../layout/kinds";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NOT_PREPARED_NOTICE, UNLISTED_NOTICE } from "../ranking/RankingWindow";
import { ScannerWindow } from "./ScannerWindow";

resetDomAfterEach();

function rankingResponse(rows: RankingRow[]) {
  return {
    body: {
      source: "kiwoom",
      fetchedAt: 1_764_205_210,
      rows,
      hidden: 0,
      end: true,
      limited: false,
      pages: 1,
    },
  };
}

test("스캐너는 neutral 신호 배지와 --series 점, null 대시, 열 머리 정렬, 미상장 알림과 활성 종목 강조를 렌더링한다", async () => {
  stubFetch((call) => {
    const req = call.json() as RankingRequest;
    if (req.ranking.kind === "volumeSurge") {
      return rankingResponse([
        {
          rank: 1,
          code: "005930",
          name: "삼성전자",
          listed: true,
          price: 70_000,
          changeRate: 3.1,
          figures: { kind: "volumeSurge", surgeRate: 280.4, surgeVolume: 1_200_000, volume: 12_345_678 },
        },
        {
          rank: 2,
          code: "999001",
          name: "미상장종목",
          listed: false,
          price: null,
          changeRate: null,
          figures: { kind: "volumeSurge", surgeRate: 150.0, surgeVolume: 100_000, volume: 200_000 },
        },
      ]);
    }
    if (req.ranking.kind === "program") {
      return rankingResponse([
        {
          rank: 1,
          code: "000660",
          name: "SK하이닉스",
          listed: true,
          price: 196_000,
          changeRate: -1.5,
          figures: { kind: "netAmounts", net: 123_400_000_000, buy: 150_000_000_000, sell: 26_600_000_000 },
        },
      ]);
    }
    return rankingResponse([]);
  });

  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const scannerId = useLayoutStore.getState().openWindow("scanner", undefined, { link: null })!;
  useSelectionStore.setState({ activeCell: cell });

  const { client } = renderWithProviders(<ScannerWindow id={scannerId} />);

  const samsung = await screen.findByTestId("scanner-row-005930");
  const unlisted = await screen.findByTestId("scanner-row-999001");
  const hynix = await screen.findByTestId("scanner-row-000660");

  expect(samsung.getAttribute("aria-current")).toBe("true");
  expect(samsung.hasAttribute("data-active")).toBe(true);
  expect(samsung.textContent).toContain("1,235만");
  expect(hynix.textContent).toContain("+1,234억");
  expect(unlisted.textContent).toContain("—");

  const badges = screen.getByTestId("scanner-window").querySelectorAll(".ui-badge.scn-badge");
  expect(badges.length).toBe(3);
  for (const badge of badges) {
    expect(badge.getAttribute("data-tone")).toBe("neutral");
    expect(badge.querySelector(".ui-badge-dot")).not.toBeNull();
  }

  expect(screen.getByRole("button", { name: "멈추기" })).toBeTruthy();

  fireEvent.click(unlisted);
  expect(useSelectionStore.getState().toasts.some((t) => t.text === UNLISTED_NOTICE)).toBe(true);

  const rateBtn = screen.getByRole("button", { name: "등락률" });
  expect(rateBtn.closest("[role=columnheader]")?.getAttribute("aria-sort")).toBe("none");
  fireEvent.click(rateBtn);
  expect(rateBtn.closest("[role=columnheader]")?.getAttribute("aria-sort")).toBe("descending");
  fireEvent.click(rateBtn);
  expect(rateBtn.closest("[role=columnheader]")?.getAttribute("aria-sort")).toBe("ascending");

  client.clear();
});

test("스캐너는 not_prepared 응답에 EmptyState를, 미지원 증권사 순위에는 안내 판을 보인다", async () => {
  stubFetch(() => ({
    status: 400,
    body: {
      error: {
        code: "not_prepared",
        message: "미리 만든 조건만 볼 수 있습니다",
        reason: null,
        retryAt: null,
        manualActionRequired: false,
      },
    },
  }));

  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  const scannerId = useLayoutStore.getState().openWindow("scanner", undefined, { link: null })!;
  const { client, unmount } = renderWithProviders(<ScannerWindow id={scannerId} />);

  await waitFor(() => {
    expect(screen.getByText(NOT_PREPARED_NOTICE)).toBeTruthy();
  });
  unmount();

  useKiwoomLinkStore.setState({
    source: {
      broker: "kis",
      keyId: "k1",
      alias: null,
      state: "connected",
      problem: null,
      retryAt: null,
      step: null,
      features: [],
      feedBroker: {
        broker: "kis",
        rankingKinds: ["tradeAmount"],
        rankingChoices: [],
        overviewFeatures: [],
      },
    },
  });

  renderWithProviders(<ScannerWindow id={scannerId} />);
  expect(screen.getByTestId("scanner-unavailable")).toBeTruthy();

  useKiwoomLinkStore.setState({ source: null });
  client.clear();
});
