// @vitest-environment happy-dom
import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { JournalPage } from "./JournalPage";

beforeEach(() => {
  useServerModeStore.setState({ kind: "local" });
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: null });
});

resetDomAfterEach();

test("매매 복기 페이지는 PageFrame 안에서 열리고 공개 모드에서는 안내 카드를 보인다", () => {
  stubFetch(() => ({ body: { records: [] } }));

  const local = renderWithProviders(<JournalPage />, { route: "/journal" });
  expect(local.container.querySelector(".page-frame[data-full-width]")).toBeTruthy();
  expect(screen.getByTestId("journal-page")).toBeTruthy();
  local.unmount();
  local.client.clear();

  useServerModeStore.setState({ kind: "public" });
  const pub = renderWithProviders(<JournalPage />, { route: "/journal" });
  expect(pub.container.querySelector(".page-frame[data-full-width]")).toBeTruthy();
  expect(screen.getByTestId("public-unavailable")).toBeTruthy();
  pub.client.clear();
});

test("JournalPage waits for useOrdersStatus before calling execution history and forensics with the selected account", async () => {
  useUiStore.getState().setOrderSettings({ ...useUiStore.getState().prefs.orderSettings, account: "acc-second" });

  let resolveOrders!: (reply: { body: OrdersStatus }) => void;
  const historyAccounts: (string | null)[] = [];
  const forensicsAccounts: (string | null)[] = [];

  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/system/orders") {
      return new Promise<{ body: OrdersStatus }>((resolve) => {
        resolveOrders = resolve;
      });
    }
    if (pathname === "/api/trading/executions/history") {
      historyAccounts.push(url.searchParams.get("account"));
      return {
        body: {
          accountRef: url.searchParams.get("account") ?? "",
          today: "2026-11-27",
          from: "2026-11-27",
          to: "2026-11-27",
          days: [],
          pendingDays: 0,
        },
      };
    }
    if (pathname === "/api/trading/executions/forensics") {
      forensicsAccounts.push(url.searchParams.get("account"));
      return {
        body: {
          date: "20261127",
          account: url.searchParams.get("account") ?? "",
          items: [],
        },
      };
    }
    return { body: {} };
  });

  const view = renderWithProviders(<JournalPage />, { route: "/journal" });
  await waitFor(() => expect(resolveOrders).toBeDefined());
  expect(historyAccounts).toEqual([]);
  expect(forensicsAccounts).toEqual([]);

  await act(async () => {
    resolveOrders({
      body: {
        state: "on",
        accountRef: "acc-market",
        accountTail: "01",
        message: "",
        accounts: [
          { keyId: "k1", broker: "kiwoom", alias: "시세", market: true, state: "on", accountRef: "acc-market", accountTail: "01" },
          { keyId: "k2", broker: "kis", alias: "한투", market: false, state: "on", accountRef: "acc-second", accountTail: "02" },
        ],
      },
    });
  });

  await waitFor(() => expect(historyAccounts).toEqual(["acc-second"]));
  await waitFor(() => expect(forensicsAccounts).toEqual(["acc-second"]));
  view.client.clear();
});
