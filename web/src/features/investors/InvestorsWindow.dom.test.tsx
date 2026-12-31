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
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { InvestorsWindow } from "./InvestorsWindow";
import { applyTodaySnapshot, isKstIntraday, nextChunkParam } from "./useInvestorDays";

beforeEach(installDomShims);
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

const TWENTY_DAYS = [...Array(28).keys()]
  .map((back) => new Date(Date.UTC(2026, 10, 9 - back)))
  .filter((date) => date.getUTCDay() % 6 !== 0)
  .map((date) => date.toISOString().slice(0, 10))
  .reverse();

const days = (scaleOf: (index: number) => number = () => 1) => TWENTY_DAYS.map((date, index) => sampleDay(date, scaleOf(index)));

const answerDays = (rows: InvestorDay[] = days()) =>
  vi.spyOn(investorsApi, "fetchInvestorDays").mockImplementation(async (_code, from, to, unit) => historyOf(rows.filter((row) => row.day >= from && row.day <= to), unit, from, to));

const rowsShown = () => screen.findAllByTestId("investors-row");
const cellText = (row: Element | undefined, column: string) => row?.querySelector(`[data-col="${column}"]`)?.textContent;
const press = (role: string, name: string) => act(async () => { fireEvent.click(screen.getByRole(role, { name })); });

describe("InvestorsWindow", () => {
  test("단위는 설정에서 바꾸고, 억과 백만은 다시 묻지 않고 주는 수량을 묻는다", async () => {
    const fetchSpy = answerDays();
    mountWindow();
    expect(cellText((await rowsShown())[0], "foreign")).toBe("+6.5억");
    expect(cellText(screen.getByTestId("investors-summary"), "foreign")).toBe("+130억20일째");
    expect(fetchSpy.mock.calls.map((call) => call[3])).toEqual(["amount"]);

    await press("button", "일별 투자자 설정");
    await press("button", "백만");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(cellText((await rowsShown())[0], "foreign")).toBe("+650");

    await press("button", "주");
    await waitFor(() => expect(fetchSpy.mock.calls.map((call) => call[3])).toEqual(["amount", "shares"]));
  });

  test("고른 기간이 모자라면 이전 날짜를 이어 받고, 새로 온 날이 없으면 멈춘다", async () => {
    const fetchSpy = answerDays([sampleDay("2026-11-09"), sampleDay("2026-08-03")]);
    mountWindow();
    await waitFor(async () => expect(await rowsShown()).toHaveLength(2));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  test("이전 기간을 받다가 실패해도 표를 남기고 이어서 보기로 다시 받는다", async () => {
    let olderFails = true;
    const fetchSpy = vi.spyOn(investorsApi, "fetchInvestorDays").mockImplementation(async (_code, from, to, unit) => {
      if (fetchSpy.mock.calls.length === 1) return historyOf([sampleDay("2026-11-09")], unit, from, to);
      if (olderFails) throw new ApiRequestError("internal", "받지 못했습니다");
      return historyOf([sampleDay("2026-08-03")], unit, from, to);
    });
    mountWindow();
    const paused = await screen.findByTestId("investors-older-paused");
    expect(paused.textContent).toContain("여기까지 불러왔습니다");
    expect(screen.getAllByTestId("investors-row")).toHaveLength(1);
    expect(screen.queryByTestId("investors-error")).toBeNull();
    fireEvent.scroll(screen.getByTestId("investors-scroller"));
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    olderFails = false;
    fireEvent.click(screen.getByRole("button", { name: "이어서 보기" }));
    await waitFor(() => expect(screen.getAllByTestId("investors-row")).toHaveLength(2));
    expect(screen.queryByTestId("investors-older-paused")).toBeNull();
  });

  test("첫 조회가 한 번 끊기면 오류 없이 다시 받아 표를 보인다", async () => {
    const fetchSpy = answerDays().mockImplementationOnce(async () => { throw new ApiRequestError("network", "서버에 연결하지 못했습니다"); });
    mountWindow();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("investors-error")).toBeNull();
    await screen.findAllByTestId("investors-row", undefined, { timeout: 3_000 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  test("공급원이 금액을 주지 않으면 수량으로 보이고 설정의 억·백만은 누를 수 없다", async () => {
    const fetchSpy = vi.spyOn(investorsApi, "fetchInvestorDays").mockImplementation(async (_code, from, to, unit) => {
      if (unit === "amount") throw new ApiRequestError("bad_request", "금액 미지원", { reason: "unsupported_by_source" });
      return historyOf(days(), "shares", from, to);
    });
    mountWindow();
    await screen.findByTestId("investors-amount-fallback");
    expect(fetchSpy.mock.calls.map((call) => call[3])).toEqual(["amount", "shares"]);
    await press("button", "일별 투자자 설정");
    const states = ["억", "백만", "주"].map((name) => screen.getByRole<HTMLButtonElement>("button", { name })).map((button) => [button.disabled, button.getAttribute("aria-pressed")]);
    expect(states).toEqual([[true, "false"], [true, "false"], [false, "true"]]);
  });

  test("장중 잠정인 날은 날짜 설명으로 알리고 날짜 옆에 점을 두지 않는다", async () => {
    vi.spyOn(investorsApi, "fetchInvestorDays").mockImplementation(async (_code, from, to, unit) => ({ ...historyOf(days(), unit, from, to), estimatedDays: ["2026-11-09"] }));
    mountWindow();
    const [today, before] = await rowsShown();
    expect([today, before].map((row) => row?.getAttribute("data-estimated"))).toEqual(["true", null]);
    expect(today?.querySelector('[data-col="day"]')?.outerHTML).toBe('<span role="cell" data-col="day" class="inv-cell inv-cell-day" title="2026-11-09 (장중 잠정)">11/09</span>');
  });
});

describe("투자자 고르기", () => {
  test("외국인은 산 금액과 판 금액, 평균가를 보이고 기록이 없는 날은 비운다", async () => {
    answerDays();
    vi.spyOn(investorsApi, "fetchInvestorSides").mockResolvedValue({
      symbol: "005930",
      days: [{ day: "2026-11-06", individual: null, foreign: { boughtWon: 6_000_000_000, boughtShares: 100_000, soldWon: 5_000_000_000, soldShares: 80_000 }, foreignWeightBp: 4_550 }],
    });
    mountWindow();
    await rowsShown();
    expect(investorsApi.fetchInvestorSides).not.toHaveBeenCalled();
    await press("radio", "외국인");
    await waitFor(() => expect(screen.getByTestId("investors-info").textContent).toContain("산 평균60,000판 평균62,500보유율45.50%"));
    const [today, before] = await rowsShown();
    expect(["bought", "sold", "foreign"].map((column) => cellText(today, column))).toEqual(["—", "—", "+6.5억"]);
    expect(["bought", "sold", "foreign"].map((column) => cellText(before, column))).toEqual(["60억", "50억", "+6.5억"].map((text) => text.replace(/^(\d+)억/, "$1.0억")));
  });

  test("기관은 다섯으로 나누어 보인다", async () => {
    answerDays();
    mountWindow();
    await rowsShown();
    await press("radio", "기관");
    expect(screen.getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["일자", "등락률", "연기금", "금융투자", "투신", "사모펀드", "그 외"]);
  });
});

describe("그래프와 끌어서 합치기", () => {
  test("그래프는 켤 때만 보이고 켜면 합계 줄이 사라진다", async () => {
    answerDays();
    mountWindow();
    await rowsShown();
    expect(screen.queryByTestId("investors-graph")).toBeNull();
    await press("button", "그래프");
    expect([...screen.getByTestId("investors-graph").querySelectorAll("[data-line-end]")].map((label) => label.textContent)).toEqual(["개인 20일째−80.0억", "외국인 20일째+130억", "기관 20일째−50.0억"]);
    expect(screen.queryByTestId("investors-summary")).toBeNull();
  });

  test("그래프가 켜져 있을 때 줄을 가리키면 그날까지의 합계로 바뀐다", async () => {
    answerDays();
    mountWindow();
    await rowsShown();
    await press("button", "그래프");
    fireEvent.pointerMove(screen.getAllByTestId("investors-row")[11]!, { pointerType: "mouse" });
    expect(screen.getByTestId("investors-graph").querySelector('[data-line-end="foreign"]')?.textContent).toBe("외국인+58.5억");
    expect(screen.getByTestId("investors-info").textContent).toContain("까지 9일");
  });

  test("줄을 끌면 그 날들만 더하고, Esc나 풀기나 누르기로 돌아온다", async () => {
    answerDays(days((index) => index + 1));
    mountWindow();
    const rows = await rowsShown();
    const total = () => cellText(screen.getByTestId("investors-summary"), "foreign");
    const drag = () => {
      fireEvent.pointerDown(rows[2]!, { button: 0, pointerType: "mouse" });
      fireEvent.pointerMove(rows[0]!, { pointerType: "mouse" });
      fireEvent.pointerUp(rows[0]!, { pointerType: "mouse" });
      fireEvent.click(rows[0]!);
    };
    const whole = total();
    drag();
    expect(screen.getByTestId("investors-summary").getAttribute("data-days")).toBe("3");
    expect(total()).toBe("+371억");
    expect(screen.getAllByTestId("investors-row").map((row) => row.getAttribute("data-picked")).slice(0, 4)).toEqual(["in", "in", "in", "out"]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(total()).toBe(whole);
    drag();
    await press("button", "풀기");
    expect(total()).toBe(whole);
    drag();
    fireEvent.click(rows[5]!);
    expect(total()).toBe(whole);
  });
});

describe("live polling helpers", () => {
  test("isKstIntraday는 NXT까지 거래하는 평일 08:00~20:00 KST만 참을 반환한다", () => {
    expect(isKstIntraday(Date.parse("2026-11-09T07:59:00+09:00"))).toBe(false);
    expect(isKstIntraday(Date.parse("2026-11-09T08:00:00+09:00"))).toBe(true);
    expect(isKstIntraday(Date.parse("2026-11-09T19:59:00+09:00"))).toBe(true);
    expect(isKstIntraday(Date.parse("2026-11-09T20:00:00+09:00"))).toBe(false);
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
