// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useServerClock } from "../../api/serverClock";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { createScreenRegistry, PhoneShell, usePhoneShellStore } from "../phone-shell";
import PhoneFlowScreen from "./screen";

const START = Date.parse("2026-12-15T13:06:00+09:00");
const SYMBOL = "005930" as SymbolCode;

let originalVisibilityState: PropertyDescriptor | undefined;
let fetchedUrls: string[] = [];

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
  fetchedUrls = [];
  installDomShims();
  vi.useFakeTimers();
  vi.setSystemTime(START);
  setDocumentVisibility("visible");
  useServerClock.setState({ serverTimeOrigin: null });
  usePhoneShellStore.setState({ symbol: SYMBOL, flowTab: "whale" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchedUrls.push(url);
      if (url.includes("/market-overview/flow/intraday")) {
        return new Response(
          JSON.stringify({
            context: { market: "kospi", phase: "regular", receivedAt: Math.floor(START / 1000), source: "kiwoom" },
            day: "2026-12-15",
            points: [
              { at: Math.floor(START / 1000) - 120, individualEok: null, foreignEok: null, institutionEok: null, programEok: 900 },
              { at: Math.floor(START / 1000), individualEok: null, foreignEok: null, institutionEok: null, programEok: 1930 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/market-overview/flow")) {
        return new Response(
          JSON.stringify({
            context: { market: "kospi", phase: "regular", receivedAt: Math.floor(START / 1000), source: "kiwoom" },
            period: "5",
            investors: {
              status: "ok",
              value: [
                { date: "2026-12-14", individualEok: -1200, foreignEok: 1900, institutionEok: -450 },
                {
                  date: "2026-12-15",
                  individualEok: -1690,
                  foreignEok: 2840,
                  institutionEok: -650,
                  institutionDetailEok: {
                    financialInvestment: -960,
                    investmentTrust: -170,
                    pensionFund: 410,
                    privateFund: 220,
                    insurance: 0,
                    bank: 0,
                    otherFinancial: 0,
                    state: 0,
                    otherCorporation: 0,
                  },
                },
              ],
            },
            program: {
              status: "ok",
              value: [
                { date: "2026-12-14", arbitrageEok: -80, nonArbitrageEok: 580, totalEok: 500 },
                { date: "2026-12-15", arbitrageEok: -210, nonArbitrageEok: 2140, totalEok: 1930 },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404, headers: { "content-type": "application/json" } });
    }),
  );
});

resetDomAfterEach();

afterEach(() => {
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function renderFlowAt(initialEntry: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const registry = createScreenRegistry({
    "../phone-flow/screen.tsx": async () => ({ default: PhoneFlowScreen }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <PhoneShell page="workspace" registry={registry} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("휴대폰 시장 수급 보기의 고르기·시장 전용·가린 탭 검증", () => {
  test("프로그램 탭은 종목별 프로그램 구독 없이 시장 집계만 보여주고 50초 가린 뒤에도 유지된다", async () => {
    renderFlowAt("/?screen=flow&section=program");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(screen.getByTestId("flow-program-section")).toBeTruthy();
    expect(screen.queryByTestId("flow-program-active-symbol")).toBeNull();
    expect(fetchedUrls.some((url) => url.includes("/program-trades"))).toBe(false);

    const kpis = screen.getByTestId("flow-program-kpis");
    expect(kpis.textContent).toContain("+1,930억");
    expect(kpis.textContent).toContain("+2,140억");
    expect(kpis.textContent).toContain("−210억");

    const chooser = screen.getByRole("radiogroup", { name: "수급 보기" });
    const choices = chooser.querySelectorAll('[role="radio"]');
    expect(Array.from(choices).map((choice) => choice.textContent)).toEqual(["흐름", "고래", "프로그램", "투자자"]);
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(screen.getByTestId("phone-flow-header-status").textContent).toContain("실시간");

    await act(async () => {
      setDocumentVisibility("hidden");
      await vi.advanceTimersByTimeAsync(50_000);
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(screen.getByTestId("flow-program-kpis").textContent).toContain("+1,930억");
    expect(screen.queryByTestId("flow-program-active-symbol")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("끊김");
  });

  test("투자자 탭은 마지막 본 종목 없이 시장 주체별 순매수와 최근 5일 표만 보여주고 레거시 거래원 URL은 고래로 폴백한다", async () => {
    renderFlowAt("/?screen=flow&section=brokers");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(screen.getByTestId("phone-flow-screen").getAttribute("data-flow-section")).toBe("whale");
    expect(screen.getByTestId("flow-whale-groups")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "투자자" }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(usePhoneShellStore.getState().flowTab).toBe("investors");
    expect(screen.getByTestId("flow-investors-market")).toBeTruthy();
    expect(screen.getByTestId("flow-investors-recent")).toBeTruthy();
    expect(screen.queryByTestId("flow-investors-actors")).toBeNull();
    expect(fetchedUrls.some((url) => url.includes("/investors"))).toBe(false);

    const marketCard = screen.getByTestId("flow-investors-market");
    expect(marketCard.querySelector('[data-subject="foreign"]')).toBeTruthy();
    expect(marketCard.querySelector('[data-subject="program"]')).toBeTruthy();
    expect(marketCard.querySelector('[data-subject="pensionFund"]')).toBeTruthy();
    expect(marketCard.querySelector('[data-subject="individual"]')).toBeTruthy();

    const recentCard = screen.getByTestId("flow-investors-recent");
    expect(recentCard.textContent).toContain("12/15");
    expect(recentCard.textContent).toContain("12/14");
    expect(recentCard.textContent).toContain("+2,840억");
  });
});
