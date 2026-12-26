import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ScreenerSignal } from "../../api/generated/ScreenerSignal";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { DEFAULT_WATCHLISTS } from "../../lib/watchlist";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useScreenerSignalsStore } from "../../stores/screenerSignals";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { attachController } from "../grid/controllers";
import * as matchedDayAction from "../jump/matchedDayAction";
import { dropPendingOpen, openResult, openResultInCell, pendingResultCode } from "./resultActions";

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
const symbol = (code: string): SymbolInfo => ({ code, name: code, market: "kospi", kind: "common", nxtEnabled: true });
const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const cell = () => chartWindows(useLayoutStore.getState().layout)[0]!;

beforeEach(() => {
  dropPendingOpen();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(CELL, { code: "005930" });
  useLayoutStore.getState().setPeriod(CELL, "W");
  useSelectionStore.setState({ activeCell: CELL, toast: null });
  useScreenerStore.setState({ followMinutePeriod: true });
  useUiStore.getState().setVenue("combined");
  useWatchlistStore.getState().load(DEFAULT_WATCHLISTS);
});
afterEach(() => vi.unstubAllGlobals());

test("결과 열기는 현재 칸의 거래소와 주기를 유지한다", async () => {
  const query = client();
  query.setQueryData(["symbol", "000660"], symbol("000660"));
  await openResult(query, "000660", null);
  expect(cell()).toMatchObject({ symbol: "000660", period: "W" });
});

test("종목 정보가 실패해도 통합으로 결과를 열 수 있다", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  await openResult(client(), "000660", null);
  expect(cell()).toMatchObject({ symbol: "000660", period: "W" });
});

test("빠른 다음 열기는 늦은 이전 응답보다 우선한다", async () => {
  let resolveFirst: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { resolveFirst = resolve; })));
  const query = client();
  const first = openResult(query, "000660", null);
  expect(pendingResultCode()).toBe("000660");
  query.setQueryData(["symbol", "035420"], symbol("035420"));
  await openResult(query, "035420", null);
  resolveFirst(Response.json(symbol("000660")));
  await first;
  expect(cell().symbol).toBe("035420");
});

test.each(["chart", "unmount"])("정보 대기 중 다른 선택은 늦은 응답으로 덮지 않는다 %s", async (change) => {
  let resolve: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
  const opened = openResult(client(), "000660", null);
  if (change === "chart") useLayoutStore.getState().setSymbol(CELL, { code: "035420" });
  else dropPendingOpen();
  resolve(Response.json(symbol("000660")));
  await opened;
  expect(cell().symbol).toBe(change === "chart" ? "035420" : "005930");
});

test("연동 그룹이 켜진 스크리너 창은 그 색의 차트로 결과를 열고, 그 색의 차트가 없으면 아무것도 바꾸지 않고 알리지 않는다", async () => {
  const query = client();
  query.setQueryData(["symbol", "000660"], symbol("000660"));
  const screener = useLayoutStore.getState().layout.windows.find((w) => w.kind === "screener")!.id;
  useLayoutStore.getState().setLink(CELL, null, CELL);
  useLayoutStore.getState().setLink(screener, "a", CELL);
  await openResult(query, "000660", screener);
  expect(cell().symbol).toBe("005930");
  expect(useSelectionStore.getState().toast).toBeNull();
  useLayoutStore.getState().setLink(CELL, "a", CELL);
  await openResult(query, "000660", screener);
  expect(cell()).toMatchObject({ symbol: "000660", period: "W" });
});

test("연동이 꺼진 창에서 openResultInCell은 활성 칸 차트의 종목을 바꾼다", async () => {
  const query = client();
  query.setQueryData(["symbol", "000660"], symbol("000660"));
  const screener = useLayoutStore.getState().layout.windows.find((w) => w.kind === "screener")!.id;
  useLayoutStore.getState().setLink(screener, null, CELL);
  await openResult(query, "000660", screener);
  expect(cell().symbol).toBe("005930");
  await openResultInCell(query, "000660", screener);
  expect(cell()).toMatchObject({ symbol: "000660", period: "W" });
});

test("차트 없는 연동 그룹에서 종목 정보를 기다리는 동안 다른 종목으로 바뀌면 늦은 응답을 버린다", async () => {
  let resolve: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
  const screener = useLayoutStore.getState().layout.windows.find((w) => w.kind === "screener")!.id;
  useLayoutStore.getState().openWindow("program", undefined, { link: "c" });
  useLayoutStore.getState().setLink(screener, "c", CELL);
  useLayoutStore.getState().sendSymbol(screener, CELL, { code: "005930" });
  expect(useLayoutStore.getState().groupSymbols.c).toBe("005930");

  const opened = openResult(client(), "000660", screener);
  expect(pendingResultCode()).toBe("000660");
  useLayoutStore.getState().sendSymbolToLink("c", CELL, { code: "035420" });
  expect(pendingResultCode()).toBeNull();
  resolve(Response.json(symbol("000660")));
  await opened;
  expect(useLayoutStore.getState().groupSymbols.c).toBe("035420");
});

test("분봉 조건 결과 열기는 주기 따라가기가 켜졌을 때 대상 차트 주기를 첫 분봉 주기로 바꾸고, 끄면 기존 주기를 유지한다", async () => {
  const query = client();
  query.setQueryData(["symbol", "000660"], symbol("000660"));
  query.setQueryData(["symbol", "035420"], symbol("035420"));

  await openResult(query, "000660", null, { period: "5m" });
  expect(cell()).toMatchObject({ symbol: "000660", period: "5m" });

  useLayoutStore.getState().setPeriod(CELL, "D");
  useScreenerStore.getState().setFollowMinutePeriod(false);
  await openResult(query, "035420", null, { period: "15m" });
  expect(cell()).toMatchObject({ symbol: "035420", period: "D" });
});

test("과거 매칭 행은 날짜 점프를 호출하고 오늘 매칭 행(jumpDate=null)은 과거 날짜 보기를 해제한다", async () => {
  const jumpToDate = vi.fn().mockResolvedValue("moved");
  const returnToLive = vi.fn();
  const detach = attachController(CELL, { jumpToDate, returnToLive } as unknown as Parameters<typeof attachController>[1]);
  try {
    const query = client();
    query.setQueryData(["symbol", "000660"], symbol("000660"));
    query.setQueryData(["symbol", "035420"], symbol("035420"));

    await openResult(query, "000660", null, { period: "5m", jumpDate: "2026-11-06" });
    await Promise.resolve();
    expect(jumpToDate).toHaveBeenCalledWith("2026-11-06");
    expect(returnToLive).not.toHaveBeenCalled();

    await openResult(query, "035420", null, { period: "5m", jumpDate: null });
    await Promise.resolve();
    expect(returnToLive).toHaveBeenCalledTimes(1);
  } finally {
    detach();
  }
});

test("총잔량 조건 결과 열기는 거래소를 KRX로 바꾸고 차트에 총잔량 지표를 잔량(주식 수) 단위로 켠다", async () => {
  const query = client();
  query.setQueryData(["symbol", "000660"], symbol("000660"));
  query.setQueryData(["symbol", "035420"], symbol("035420"));

  await openResult(query, "000660", null, { period: "5m", venue: "krx", quoteTotalsShares: true });
  expect(useUiStore.getState().prefs.venue).toBe("krx");
  expect(cell()).toMatchObject({ symbol: "000660", period: "5m" });
  const added = cell().chartSettings.indicators.find((ind) => ind.spec.kind === "quoteTotals");
  expect(added?.spec).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true });
  expect(added?.visible).toBe(true);

  useLayoutStore.getState().updateIndicator(CELL, added!.id, { spec: { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: false }, visible: false });
  await openResult(query, "035420", null, { period: "15m", venue: "krx", quoteTotalsShares: true });
  const updated = cell().chartSettings.indicators.filter((ind) => ind.spec.kind === "quoteTotals");
  expect(updated).toHaveLength(1);
  expect(updated[0]!.spec).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: false });
  expect(updated[0]!.visible).toBe(true);
});

test("호가비 조건 결과 열기는 거래소를 KRX로 바꾸고 차트에 호가비 지표를 켠 뒤 중복 없이 복원한다", async () => {
  const query = client();
  query.setQueryData(["symbol", "000660"], symbol("000660"));
  query.setQueryData(["symbol", "035420"], symbol("035420"));

  await openResult(query, "000660", null, { period: "5m", venue: "krx", quoteRatio: true });
  expect(useUiStore.getState().prefs.venue).toBe("krx");
  expect(cell()).toMatchObject({ symbol: "000660", period: "5m" });
  const added = cell().chartSettings.indicators.find((ind) => ind.spec.kind === "quoteRatio");
  expect(added?.spec).toEqual({ kind: "quoteRatio", view: "area" });
  expect(added?.style.width).toBe(2);
  expect(added?.visible).toBe(true);

  useLayoutStore.getState().updateIndicator(CELL, added!.id, { visible: false });
  await openResult(query, "035420", null, { period: "15m", venue: "krx", quoteRatio: true });
  const restored = cell().chartSettings.indicators.filter((ind) => ind.spec.kind === "quoteRatio");
  expect(restored).toHaveLength(1);
  expect(restored[0]!.id).toBe(added!.id);
  expect(restored[0]!.visible).toBe(true);

  await openResult(query, "000660", null, { period: "5m", venue: "krx", quoteRatio: true });
  expect(cell().chartSettings.indicators.filter((ind) => ind.spec.kind === "quoteRatio")).toHaveLength(1);
});

test("과거 결과 열기는 일봉 차트에 focusCellMatchedDay, 분봉 차트에 jumpCellToDate를 호출하며 차트 주기를 바꾸지 않고 잠긴 창·다른 연동 그룹은 건드리지 않는다", async () => {
  const focusSpy = vi.spyOn(matchedDayAction, "focusCellMatchedDay").mockImplementation(() => {});
  const layoutStore = useLayoutStore.getState();
  const screener = layoutStore.layout.windows.find((w) => w.kind === "screener")!.id;
  const dailyId = CELL;
  const minuteId = layoutStore.addChart(CELL, null, undefined, { link: "a" })!;
  const lockedId = layoutStore.addChart(CELL, null, undefined, { link: "a" })!;
  const otherLinkId = layoutStore.addChart(CELL, null, undefined, { link: "b" })!;
  layoutStore.setLink(screener, "a", CELL);
  layoutStore.setLink(dailyId, "a", CELL);
  layoutStore.setPeriod(dailyId, "D");
  layoutStore.setPeriod(minuteId, "10m");
  layoutStore.setPeriod(lockedId, "D");
  layoutStore.setPeriod(otherLinkId, "D");
  layoutStore.setSymbol(lockedId, { code: "005930" });
  layoutStore.setSymbol(otherLinkId, { code: "005930" });
  layoutStore.toggleWindowLock(lockedId, CELL);

  const minuteJump = vi.fn().mockResolvedValue("moved");
  const detachMinute = attachController(minuteId, { jumpToDate: minuteJump, returnToLive: vi.fn() } as unknown as Parameters<typeof attachController>[1]);
  try {
    useScreenerStore.setState({ followPastDay: true });
    const query = client();
    query.setQueryData(["symbol", "000660"], symbol("000660"));

    await openResult(query, "000660", screener, { pastDay: "2026-11-18" });
    await Promise.resolve();

    const charts = chartWindows(useLayoutStore.getState().layout);
    expect(charts.find((c) => c.id === dailyId)).toMatchObject({ symbol: "000660", period: "D" });
    expect(charts.find((c) => c.id === minuteId)).toMatchObject({ symbol: "000660", period: "10m" });
    expect(charts.find((c) => c.id === lockedId)).toMatchObject({ symbol: "005930", period: "D" });
    expect(charts.find((c) => c.id === otherLinkId)).toMatchObject({ symbol: "005930", period: "D" });
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledWith(dailyId, "2026-11-18");
    expect(minuteJump).toHaveBeenCalledTimes(1);
    expect(minuteJump).toHaveBeenCalledWith("2026-11-18");
  } finally {
    detachMinute();
    focusSpy.mockRestore();
  }
});

test("연동이 꺼진 스크리너에서 과거 결과를 열면 활성 칸 차트로 보내고, 누르면 매칭일로 이동이 꺼져 있으면 종목만 보내고 기존 매칭일 표시를 지운다", async () => {
  const focusSpy = vi.spyOn(matchedDayAction, "focusCellMatchedDay").mockImplementation(() => {});
  const jumpToDate = vi.fn().mockResolvedValue("moved");
  const clearMatchedDay = vi.fn();
  const layoutStore = useLayoutStore.getState();
  const screener = layoutStore.layout.windows.find((w) => w.kind === "screener")!.id;
  layoutStore.setLink(screener, null, CELL);
  layoutStore.setLink(CELL, null, CELL);
  layoutStore.setPeriod(CELL, "D");
  const detach = attachController(CELL, { jumpToDate, returnToLive: vi.fn(), clearMatchedDay } as unknown as Parameters<typeof attachController>[1]);
  try {
    const query = client();
    query.setQueryData(["symbol", "000660"], symbol("000660"));
    query.setQueryData(["symbol", "035420"], symbol("035420"));

    useScreenerStore.setState({ followPastDay: true });
    await openResult(query, "000660", screener, { pastDay: "2026-11-18" });
    await Promise.resolve();
    expect(cell()).toMatchObject({ symbol: "000660", period: "D" });
    expect(focusSpy).toHaveBeenCalledWith(CELL, "2026-11-18");

    focusSpy.mockClear();
    clearMatchedDay.mockClear();
    useScreenerStore.setState({ followPastDay: false });
    await openResult(query, "035420", screener, { pastDay: "2026-10-02" });
    await Promise.resolve();
    expect(cell()).toMatchObject({ symbol: "035420", period: "D" });
    expect(focusSpy).not.toHaveBeenCalled();
    expect(jumpToDate).not.toHaveBeenCalled();
    expect(clearMatchedDay).toHaveBeenCalledWith({ returnToLatest: false });
  } finally {
    detach();
    focusSpy.mockRestore();
  }
});

test("누르면 매칭일로 이동이 꺼진 상태에서 과거 결과를 열면 대상 일봉 차트의 기존 매칭일 표시를 지우고 분봉 차트는 건드리지 않는다", async () => {
  const focusSpy = vi.spyOn(matchedDayAction, "focusCellMatchedDay").mockImplementation(() => {});
  const clearSpy = vi.spyOn(matchedDayAction, "clearCellMatchedDay").mockImplementation(() => {});
  const layoutStore = useLayoutStore.getState();
  const screener = layoutStore.layout.windows.find((w) => w.kind === "screener")!.id;
  const dailyId = CELL;
  const minuteId = layoutStore.addChart(CELL, null, undefined, { link: "a" })!;
  layoutStore.setLink(screener, "a", CELL);
  layoutStore.setLink(dailyId, "a", CELL);
  layoutStore.setPeriod(dailyId, "D");
  layoutStore.setPeriod(minuteId, "5m");
  layoutStore.setSymbol(dailyId, { code: "005930" });
  layoutStore.setSymbol(minuteId, { code: "005930" });

  try {
    useScreenerStore.setState({ followPastDay: false });
    const query = client();
    query.setQueryData(["symbol", "005930"], symbol("005930"));

    await openResult(query, "005930", screener, { pastDay: "2026-11-18" });
    await Promise.resolve();

    expect(focusSpy).not.toHaveBeenCalled();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(clearSpy).toHaveBeenCalledWith(dailyId, { returnToLatest: false });
  } finally {
    focusSpy.mockRestore();
    clearSpy.mockRestore();
  }
});

test("과거 결과 행의 맞은 표시는 일봉에는 매칭일에 고정해 넘기고, 분봉과 이동 끄기에는 고정하지 않으며 행마다 갈아 끼운다", async () => {
  const focusSpy = vi.spyOn(matchedDayAction, "focusCellMatchedDay").mockImplementation(() => {});
  const clearSpy = vi.spyOn(matchedDayAction, "clearCellMatchedDay").mockImplementation(() => {});
  const layoutStore = useLayoutStore.getState();
  const screener = layoutStore.layout.windows.find((w) => w.kind === "screener")!.id;
  const minuteId = layoutStore.addChart(CELL, null, undefined, { link: "a" })!;
  layoutStore.setLink(screener, "a", CELL);
  layoutStore.setLink(CELL, "a", CELL);
  layoutStore.setPeriod(CELL, "D");
  layoutStore.setPeriod(minuteId, "5m");
  const detach = attachController(minuteId, { jumpToDate: vi.fn().mockResolvedValue("moved"), returnToLive: vi.fn() } as unknown as Parameters<typeof attachController>[1]);
  const marks = () => useScreenerSignalsStore.getState().byCell;
  const openDay = async (day: string, list?: ScreenerSignal[]) => {
    await openResult(query, "000660", screener, { pastDay: day, signals: list && { list, asOf: day } });
    await Promise.resolve();
  };
  const query = client();
  query.setQueryData(["symbol", "000660"], symbol("000660"));
  const first: ScreenerSignal[] = [{ name: "매수신호", period: "D", date: "2026-11-18" }];
  const second: ScreenerSignal[] = [{ name: "매수신호", period: "D", date: "2026-10-02" }];

  try {
    useScreenerStore.setState({ followPastDay: true });
    await openDay("2026-11-18", first);
    expect(marks()[CELL]).toEqual({ symbol: "000660", signals: first, anchored: true });
    expect(marks()[minuteId]).toEqual({ symbol: "000660", signals: first, anchored: false });

    await openDay("2026-10-02", second);
    expect(marks()[CELL]).toEqual({ symbol: "000660", signals: second, anchored: true });

    useScreenerStore.setState({ followPastDay: false });
    await openDay("2026-11-18", first);
    expect(marks()[CELL]).toEqual({ symbol: "000660", signals: first, anchored: false });

    await openDay("2026-10-02");
    expect(marks()[CELL]).toBeUndefined();
    expect(marks()[minuteId]).toBeUndefined();
  } finally {
    detach();
    focusSpy.mockRestore();
    clearSpy.mockRestore();
  }
});
