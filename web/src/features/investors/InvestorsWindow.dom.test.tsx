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
import { applyTodaySnapshot, isKstIntraday, nextChunkParam } from "./useInvestorDays";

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
      fireEvent.click(screen.getByRole("radio", { name: "백만" }));
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(foreignSummary?.textContent).toContain("+1,950백만");

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "주" }));
    });
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    expect(fetchSpy.mock.calls[1]?.[3]).toBe("shares");
  });

  test("이전 기간을 받다가 실패해도 표를 남기고 이어서 보기로 다시 받는다", async () => {
    let olderFails = true;
    const fetchSpy = vi.spyOn(investorsApi, "fetchInvestorDays").mockImplementation(async (_code, from, to, unit) => {
      if (fetchSpy.mock.calls.length === 1) return historyOf([sampleDay("2026-11-09")], unit, from, to);
      if (olderFails) throw new ApiRequestError("internal", "받지 못했습니다");
      return historyOf([sampleDay("2026-08-03")], unit, from, to);
    });
    mountWindow();
    const scroller = await screen.findByTestId("investors-scroller");
    fireEvent.scroll(scroller);

    const paused = await screen.findByTestId("investors-older-paused");
    expect(paused.textContent).toContain("여기까지 불러왔습니다");
    expect(screen.getAllByTestId("investors-row")).toHaveLength(1);
    expect(screen.queryByTestId("investors-error")).toBeNull();
    fireEvent.scroll(scroller);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    olderFails = false;
    fireEvent.click(screen.getByRole("button", { name: "이어서 보기" }));
    await waitFor(() => expect(screen.getAllByTestId("investors-row")).toHaveLength(2));
    expect(screen.queryByTestId("investors-older-paused")).toBeNull();
  });

  test("첫 조회가 한 번 끊기면 오류 없이 다시 받아 표를 보인다", async () => {
    const fetchSpy = vi
      .spyOn(investorsApi, "fetchInvestorDays")
      .mockImplementationOnce(async () => { throw new ApiRequestError("network", "서버에 연결하지 못했습니다"); })
      .mockImplementation(async (_code, from, to, unit) => historyOf([sampleDay("2026-11-09")], unit, from, to));
    mountWindow();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("investors-error")).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId("investors-row")).toHaveLength(1), { timeout: 3_000 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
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

    const eokBtn = screen.getByRole("radio", { name: "억" }) as HTMLButtonElement;
    const millionBtn = screen.getByRole("radio", { name: "백만" }) as HTMLButtonElement;
    const sharesBtn = screen.getByRole("radio", { name: "주" }) as HTMLButtonElement;
    expect(eokBtn.disabled).toBe(true);
    expect(millionBtn.disabled).toBe(true);
    expect(sharesBtn.disabled).toBe(false);
    expect(sharesBtn.getAttribute("aria-checked")).toBe("true");
  });

  test("잠정 행은 점·배경 표식을 보이고 3일 이상 연속 순매수·순매도는 요약과 칸에 강조된다", async () => {
    vi.spyOn(investorsApi, "fetchInvestorDays").mockImplementation(async (_code, from, to, unit) => ({
      ...historyOf(
        [
          sampleDay("2026-11-04", 1),
          sampleDay("2026-11-05", 1),
          sampleDay("2026-11-06", 1),
          sampleDay("2026-11-09", 2),
        ],
        unit,
        from,
        to,
      ),
      estimatedDays: ["2026-11-09"],
    }));

    mountWindow();

    await waitFor(() => {
      expect(screen.getAllByTestId("investors-row")).toHaveLength(4);
    });

    const rows = screen.getAllByTestId("investors-row");
    expect(rows[0]?.getAttribute("data-day")).toBe("2026-11-09");
    expect(rows[0]?.getAttribute("data-estimated")).toBe("true");
    expect(rows[0]?.querySelector('[data-testid="investors-estimated-dot"]')).toBeTruthy();
    expect(rows[1]?.getAttribute("data-estimated")).toBeNull();

    const foreignStreak = screen.getByTestId("investors-streak-foreign");
    expect(foreignStreak.textContent).toBe("4일 연속 순매수");
    const individualStreak = screen.getByTestId("investors-streak-individual");
    expect(individualStreak.textContent).toBe("4일 연속 순매도");

    for (const row of rows) {
      expect(row.querySelector('[data-col="foreign"]')?.getAttribute("data-streak")).toBe("buy");
      expect(row.querySelector('[data-col="individual"]')?.getAttribute("data-streak")).toBe("sell");
    }
  });
});

describe("InvestorsWindow 요약 칸", () => {
  test("연속 일수가 없으면 요약 칸 안내는 기간 합계이고 이름·금액·안내가 따로 있다", async () => {
    vi.spyOn(investorsApi, "fetchInvestorDays").mockImplementation(async (_code, from, to, unit) =>
      historyOf([sampleDay("2026-11-06", 1), sampleDay("2026-11-09", 2)], unit, from, to),
    );
    mountWindow();
    await waitFor(() => {
      expect(screen.getAllByTestId("investors-row")).toHaveLength(2);
    });
    const cards = [...screen.getByTestId("investors-summary").querySelectorAll("[data-summary-actor]")];
    expect(cards.map((card) => card.querySelector(".inv-summary-label")?.textContent)).toEqual(["개인", "외국인", "기관계"]);
    expect(cards.map((card) => card.querySelector(".inv-summary-note")?.textContent)).toEqual(["20일 합계", "20일 합계", "20일 합계"]);
    expect(cards.map((card) => card.querySelector(".inv-summary-val")?.textContent)).toEqual(["−12억", "+20억", "−7.5억"]);
    expect(screen.queryByTestId("investors-streak-foreign")).toBeNull();
  });
});

describe("live polling helpers", () => {
  test("isKstIntraday는 평일 09:00~15:30 KST만 참을 반환한다", () => {
    expect(isKstIntraday(Date.parse("2026-11-09T08:59:00+09:00"))).toBe(false);
    expect(isKstIntraday(Date.parse("2026-11-09T09:00:00+09:00"))).toBe(true);
    expect(isKstIntraday(Date.parse("2026-11-09T15:29:00+09:00"))).toBe(true);
    expect(isKstIntraday(Date.parse("2026-11-09T15:30:00+09:00"))).toBe(false);
    expect(isKstIntraday(Date.parse("2026-11-07T10:30:00+09:00"))).toBe(false);
  });

  test("applyTodaySnapshot은 첫 묶음의 오늘 행과 estimatedDays만 덮어쓴다", () => {
    const page0 = historyOf(
      [sampleDay("2026-11-06", 1), sampleDay("2026-11-09", 1)],
      "amount",
      "2026-08-11",
      "2026-11-09",
    );
    const snapshot: InvestorDayHistory = {
      ...historyOf([sampleDay("2026-11-09", 5)], "amount", "2026-11-09", "2026-11-09"),
      estimatedDays: ["2026-11-09"],
    };
    const next = applyTodaySnapshot(
      { pages: [page0], pageParams: [{ from: "2026-08-11", to: "2026-11-09" }] },
      snapshot,
      "2026-11-09",
    );
    expect(next?.pages[0]?.days).toHaveLength(2);
    expect(next?.pages[0]?.days[1]?.foreign).toBe(3250);
    expect(next?.pages[0]?.estimatedDays).toEqual(["2026-11-09"]);
  });

  test("nextChunkParam은 공용 하한(earliestDay)에 닿으면 더 요청하지 않는다", () => {
    const pageAtLimit = historyOf(
      [sampleDay("2025-11-11", 1)],
      "amount",
      "2025-11-09",
      "2026-02-07",
    );
    expect(nextChunkParam(pageAtLimit, "2025-11-09")).toBeUndefined();
  });
});
