// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { createTestQueryClient } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { nameOf } from "../backtest-page/drawer";
import { readDraft } from "../backtest-page/draft";
import type { ExperimentRun } from "../backtest-page/runs";

const data = vi.hoisted(() => ({
  sales: [] as unknown[],
  runs: [] as unknown[],
  unread: 0,
}));

vi.mock("../order/useOrderAccount", () => ({ useOrderAccount: () => ({ current: { state: "on", ref: "acc-1" } }) }));
vi.mock("../journal-page/useRealizedSales", () => ({ useRealizedSales: () => ({ data: data.sales }) }));
vi.mock("../backtest-page/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../backtest-page/runs")>()),
  getRunStore: () => ({ list: async () => data.runs as ExperimentRun[] }),
}));
vi.mock("../../api/requests", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/requests")>()),
  fetchMyRequests: async () => ({ requests: [], unreadCount: data.unread }),
}));
vi.mock("../whats-new/PhoneReleases", () => ({ PhoneReleases: () => null }));

import { PhoneMeMenu } from "./PhoneMeMenu";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  localStorage.clear();
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: { state: "signed_in", provider: "google", accountId: "acc-1", signedInAt: 1, sync: { state: "running", lastSuccessAt: 1, pendingDocuments: 0, refusedDocuments: 0, lastError: null } } });
  useCommPanelStore.setState({ onlineCount: null });
  data.sales = [];
  data.runs = [];
  data.unread = 0;
});

function renderMenu() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PhoneMeMenu scrollRef={createRef<HTMLDivElement | null>()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const valueOf = (place: string) => document.querySelector(`[data-me-place="${place}"] .phone-me-menu-value`)?.textContent;

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test("자료가 있으면 오늘 손익·백테스트·접속 수·새 답변을 줄에 보인다", async () => {
  data.sales = [{ day: "2026-12-18", code: "005930", name: "삼성전자", qty: 10, buyAmt: 700_000, sellAmt: 730_000, fee: 100, tax: 900 }];
  data.runs = [{ metrics: { totalReturn: -0.123 } }];
  data.unread = 2;
  useCommPanelStore.setState({ onlineCount: 12 });
  renderMenu();

  await vi.waitFor(() => expect(valueOf("requests")).toBe("새 답변 2"));
  await vi.waitFor(() => expect(valueOf("backtest")).toBe(`${nameOf(readDraft().source)} −12.30%`));
  expect(valueOf("journal")).toBe("오늘 +29,000원");
  expect(valueOf("chat")).toBe("12명 접속");
  expect(screen.getByRole("button", { name: "매매 복기" }).getAttribute("aria-describedby")).toBeTruthy();
});

test("자료가 없으면 그 줄의 값을 비운다", async () => {
  renderMenu();
  await settled();

  for (const place of ["journal", "backtest", "chat", "requests", "board"]) expect(valueOf(place)).toBeUndefined();
});
