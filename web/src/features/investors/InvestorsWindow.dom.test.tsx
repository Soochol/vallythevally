// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorDayHistory } from "../../api/generated/InvestorDayHistory";
import type { InvestorUnit } from "../../api/generated/InvestorUnit";
import { ApiRequestError } from "../../api/http";
import * as investorsApi from "../../api/investors";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { resetDomAfterEach } from "../../test/domSetup";
import { InvestorsWindow } from "./InvestorsWindow";

resetDomAfterEach();

function sampleDay(day: string, scale = 1): InvestorDay {
  return {
    day,
    closeWon: 61300,
    changeRateBp: 250,
    volume: 120000,
    turnoverMillionWon: 7300,
    individual: -400 * scale,
    foreign: 650 * scale,
    institution: -250 * scale,
    financialInvestment: -100 * scale,
    insurance: 20 * scale,
    investmentTrust: -50 * scale,
    otherFinancial: 0,
    bank: 10 * scale,
    pensionFund: -120 * scale,
    privateFund: -10 * scale,
    government: 0,
    otherCorporation: 0,
    domesticForeign: 0,
  };
}

function historyOf(days: InvestorDay[], unit: InvestorUnit, from: string, to: string): InvestorDayHistory {
  return {
    unit,
    symbol: "005930",
    from,
    to,
    coverage: { kind: "whole_range" },
    days,
    source: "kiwoom",
    skippedDays: [],
    undatedRows: [],
  };
}

function mountWindow() {
  const id = windowId("investors");
  const chart = DEFAULT_LAYOUT.windows[0]!;
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      chart.kind === "chart" ? { ...chart, link: "a", symbol: "005930" } : chart,
      { id, link: "a", kind: "investors" },
    ],
  });
  useSelectionStore.setState({ activeCell: chart.id });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <InvestorsWindow id={id} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("InvestorsWindow", () => {
  test("억↔백만 전환은 추가 요청 없이 표시만 바꾸고, 주 전환 시 shares를 요청한다", async () => {
    const fetchSpy = vi
      .spyOn(investorsApi, "fetchInvestorDays")
      .mockImplementation(async (_code, from, to, unit) =>
        historyOf(
          [sampleDay("2026-11-06", 1), sampleDay("2026-11-09", 2)],
          unit,
          from,
          to,
        ),
      );

    mountWindow();

    await waitFor(() => {
      expect(screen.getAllByTestId("investors-row")).toHaveLength(2);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[3]).toBe("amount");

    const foreignSummary = screen.getByTestId("investors-summary").querySelector('[data-summary-actor="foreign"]');
    expect(foreignSummary?.textContent).toContain("+20억");
    const firstRowForeign = screen.getAllByTestId("investors-row")[1]?.querySelector('[data-col="foreign"]');
    expect(firstRowForeign?.textContent).toBe("+6.5");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "백만" }));
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(foreignSummary?.textContent).toContain("+1,950백만");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "주" }));
    });
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    expect(fetchSpy.mock.calls[1]?.[3]).toBe("shares");
  });

  test("금액 단위가 400 미지원이면 수량으로 자동 폴백하고 억·백만 버튼을 비활성화한다", async () => {
    const fetchSpy = vi
      .spyOn(investorsApi, "fetchInvestorDays")
      .mockImplementation(async (_code, from, to, unit) => {
        if (unit === "amount") {
          throw new ApiRequestError("bad_request", "금액 미지원", { reason: "unsupported_by_source" });
        }
        return historyOf([sampleDay("2026-11-09", 10)], "shares", from, to);
      });

    mountWindow();

    await waitFor(() => {
      expect(screen.getByTestId("investors-amount-fallback")).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0]?.[3]).toBe("amount");
    expect(fetchSpy.mock.calls[1]?.[3]).toBe("shares");

    const eokBtn = screen.getByRole("button", { name: "억" }) as HTMLButtonElement;
    const millionBtn = screen.getByRole("button", { name: "백만" }) as HTMLButtonElement;
    const sharesBtn = screen.getByRole("button", { name: "주" }) as HTMLButtonElement;
    expect(eokBtn.disabled).toBe(true);
    expect(millionBtn.disabled).toBe(true);
    expect(sharesBtn.disabled).toBe(false);
    expect(sharesBtn.getAttribute("aria-pressed")).toBe("true");
  });
});
