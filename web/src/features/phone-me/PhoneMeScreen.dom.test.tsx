// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useSessionProfileStore } from "../../session/session";
import { useUiStore } from "../../stores/ui";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PhoneLiveProvider } from "../phone-shell/usePhoneVisibility";
import PhoneMeScreen from "./screen";

resetDomAfterEach();

function renderPhoneMe() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onOpenStock = vi.fn();
  const scrollRef = createRef<HTMLDivElement | null>();

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PhoneLiveProvider active visible resumeCount={0}>
          <PhoneMeScreen
            active
            liveActive
            scrollRef={scrollRef}
            symbol="005930"
            section={null}
            stockContext={null}
            menuOpen={false}
            onOpenStock={onOpenStock}
            onSelectStockSymbol={vi.fn()}
            onOpenScreen={vi.fn()}
            onOpenFlow={vi.fn()}
            onOpenMenu={vi.fn()}
            onSetSection={vi.fn()}
            onBack={vi.fn()}
            onOpenSearch={vi.fn()}
          />
        </PhoneLiveProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { ...utils, onOpenStock };
}

beforeEach(() => {
  installDomShims();
  document.documentElement.dataset.theme = "dark";
  usePhoneShellStore.getState().setDensity("normal");
  useServerModeStore.setState({ kind: "public" });
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useSessionProfileStore.setState({ nickname: null, chosenNickname: "홍길동", email: null });
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "acc-123456",
      signedInAt: 1_700_000_000,
      sync: {
        state: "running",
        lastSuccessAt: 1_700_000_000,
        pendingDocuments: 0,
        refusedDocuments: 0,
        lastError: null,
      },
    },
  });
  useKiwoomLinkStore.setState({ status: null });
  useRealtimeStore.setState({
    connection: { socket: "closed" },
  });
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  stubFetch(() => ({ body: {} }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("계정·설정 화면은 탭과 하단 바 없이 평면 목록, 인라인 색상·밀도, 약관 시트, 로그아웃을 제공한다", async () => {
  renderPhoneMe();

  expect(screen.queryByTestId("phone-bottom-bar")).toBeNull();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("button", { name: "매매 복기" })).toBeNull();
  expect(screen.queryByRole("button", { name: "백테스트" })).toBeNull();

  const profile = screen.getByTestId("phone-me-profile");
  expect(profile.textContent).toContain("홍길동");
  expect(profile.textContent).toContain("Google");

  const quoteRow = screen.getByTestId("phone-me-quote-row");
  expect(quoteRow.tagName).toBe("DIV");
  fireEvent.click(quoteRow);
  expect(useSelectionStore.getState().dialog).toBeNull();

  const colorGroup = screen.getByRole("group", { name: "색상" });
  fireEvent.click(within(colorGroup).getByRole("button", { name: "화이트" }));
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(within(colorGroup).getByRole("button", { name: "화이트" }).getAttribute("aria-pressed")).toBe("true");

  const densityGroup = screen.getByRole("group", { name: "목록 줄 높이" });
  fireEvent.click(within(densityGroup).getByRole("button", { name: "촘촘" }));
  expect(usePhoneShellStore.getState().density).toBe("compact");
  expect(within(densityGroup).getByRole("button", { name: "촘촘" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByTestId("phone-me-account-settings-row"));
  expect(useSelectionStore.getState().dialog).toEqual({
    kind: "system-settings",
    place: { at: "menu", menu: "account" },
  });

  fireEvent.click(screen.getByTestId("phone-me-legal-row"));
  const legalSheet = screen.getByTestId("phone-me-legal-sheet");
  const termsLink = within(legalSheet).getByRole("link", { name: "이용약관" });
  const privacyLink = within(legalSheet).getByRole("link", { name: "개인정보처리방침" });
  expect(termsLink.getAttribute("href")).toBe("/terms.html");
  expect(privacyLink.getAttribute("href")).toBe("/privacy.html");

  fireEvent.click(within(legalSheet).getByRole("button", { name: "닫기" }));
  expect(screen.queryByTestId("phone-me-legal-sheet")).toBeNull();

  const opensource = screen.getByTestId("phone-me-opensource-row");
  expect(within(opensource).getByRole("link", { name: "Lightweight Charts" })).toBeTruthy();

  fireEvent.click(screen.getByTestId("phone-me-logout-row"));
  await waitFor(() => {
    expect(screen.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" })).toBeTruthy();
  });
});

test("증권사 계좌 행을 누르면 보유 종목과 미체결 하위 보기로 들어가고 뒤로 버튼으로 목록으로 돌아온다", async () => {
  useServerModeStore.setState({ kind: "local" });
  useAccountStore.setState({ status: { state: "local_only" } });
  useRealtimeStore.setState({
    connection: { socket: "open", status: { realtime: "live", since: 1_794_186_000, backfilling: false } },
  });

  vi.spyOn(await import("../../orders/start"), "ordersRuntime").mockReturnValue({
    orders: {
      status: async () => ({
        state: "on",
        accounts: [{ ref: "kiwoom:1234", broker: "kiwoom", tail: "34", state: "on", reason: null }],
        defaultAccount: "kiwoom:1234",
        capabilities: {},
      }),
      balance: async () => ({
        accountRef: "kiwoom:1234",
        totalPurchase: 700_000,
        totalEvaluation: 750_000,
        totalProfit: 50_000,
        estimatedAsset: null,
        creditHoldings: [],
        holdings: [
          {
            code: "005930",
            name: "삼성전자",
            quantity: 10,
            sellableQuantity: 10,
            averagePrice: 70_000,
            currentPrice: 75_000,
            evaluationProfit: 50_000,
            profitRateCenti: 714,
          },
        ],
      }),
      openOrders: async () => ({
        orders: [
          {
            orderNo: "ord-1",
            symbol: "000660",
            name: "SK하이닉스",
            side: "buy",
            priceKind: "limit",
            price: 200_000,
            openQuantity: 2,
            orderedAt: "09:15:00",
            funding: "cash",
          },
        ],
      }),
    },
  } as never);

  renderPhoneMe();

  expect(screen.queryByTestId("phone-me-logout-row")).toBeNull();
  const quoteRow = screen.getByTestId("phone-me-quote-row");
  expect(quoteRow.tagName).toBe("BUTTON");
  fireEvent.click(quoteRow);
  expect(useSelectionStore.getState().dialog).toEqual({
    kind: "system-settings",
    place: { at: "menu", menu: "kiwoom" },
  });

  fireEvent.click(screen.getByTestId("phone-me-account-settings-row"));
  expect(useSelectionStore.getState().dialog).toEqual({
    kind: "system-settings",
    place: { at: "menu", menu: "general" },
  });

  fireEvent.click(screen.getByTestId("phone-me-broker-row"));
  expect(screen.getByTestId("phone-me-screen").getAttribute("data-me-view")).toBe("broker");
  expect(screen.getByRole("button", { name: "연결 설정" })).toBeTruthy();

  await waitFor(() => {
    expect(screen.getByTestId("phone-me-holdings").textContent).toContain("삼성전자");
    expect(screen.getByTestId("phone-me-open-orders").textContent).toContain("SK하이닉스");
  });

  fireEvent.click(screen.getByTestId("phone-me-broker-back"));
  expect(screen.getByTestId("phone-me-screen").getAttribute("data-me-view")).toBe("list");
});

test("공개 모드에서 금고가 없으면 연결 설정을 숨기고 시세 행은 정적 표시하며 로그아웃 상태에서도 계정 설정을 연다", () => {
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: { state: "signed_out" } });

  renderPhoneMe();

  const quoteRow = screen.getByTestId("phone-me-quote-row");
  expect(quoteRow.tagName).toBe("DIV");
  expect(quoteRow.querySelector("svg")).toBeNull();

  fireEvent.click(screen.getByTestId("phone-me-account-settings-row"));
  expect(useSelectionStore.getState().dialog).toEqual({
    kind: "system-settings",
    place: { at: "menu", menu: "account" },
  });

  fireEvent.click(screen.getByTestId("phone-me-broker-row"));
  expect(screen.getByTestId("phone-me-screen").getAttribute("data-me-view")).toBe("broker");
  expect(screen.queryByRole("button", { name: "연결 설정" })).toBeNull();
});
