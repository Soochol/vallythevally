// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import { EMPTY_REFETCH_STATUS, PUBLIC_UPDATE_TOOLTIP } from "../../lib/screener";
import { useServerModeStore } from "../../api/serverMode";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { windowId } from "../../layout/kinds";
import { ScreenerPanel } from "./ScreenerPanel";

const STATUS: ScreenerStatus = {
  lastDay: "2026-11-06",
  needDay: "2026-11-06",
  todayAvailable: false,
  fullHistory: { done: 16, total: 16 },
  unconfirmed: 0,
  update: null,
  refetch: EMPTY_REFETCH_STATUS,
};

const WEEKLY_HIGH: Screen = {
  id: "plain",
  name: "주봉 신고가",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "W", recentBars: 4, field: "high", n: 52 } satisfies Condition],
};

beforeEach(() => {
  useServerModeStore.setState({ kind: "local" });
  useScreenerStore.setState({ runs: {}, storeVersion: 0, seen: null });
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
});

resetDomAfterEach();

function setupScreener(initial: Screen[] = [WEEKLY_HIGH]) {
  let doc: Screens = { revision: 1, screens: initial };
  const runBodies: Screen[] = [];
  const api = stubFetch(({ method, pathname, json }) => {
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/screener/status") return { body: STATUS };
    if (pathname === "/api/screens") {
      if (method === "PUT") {
        const body = json() as Screens;
        doc = { revision: doc.revision + 1, screens: body.screens };
      }
      return { body: doc };
    }
    if (pathname === "/api/screener/run" || pathname === "/api/screener/live") {
      const parsed = json() as Screen | { screen: Screen };
      const screenBody = "screen" in parsed ? parsed.screen : parsed;
      runBodies.push(screenBody);
      const result: ScreenerResult = {
        asOf: "2026-11-06",
        collectionStartedAt: 1_700_000_000,
        collectionCompletedAt: 1_700_000_005,
        missingSummary: 0,
        universe: 16,
        excluded: { listedTooShort: 2, historyShort: 0, unconfirmed: 0 },
        rows: [
          {
            symbol: "120010",
            name: "가상교차급증",
            close: 50_000,
            changeRate: 4.2,
            matchedDate: "2026-11-06",
            latestBarDate: "2026-11-06",
            provisional: false,
            programNetMillionWon: 1700,
            tradedMillionWon: 95_000,
          },
        ],
      };
      return {
        body: pathname === "/api/screener/live"
          ? { token: "0000000000000001.0000000000000001", cadence: "closed", nextCheckAt: null, result }
          : result,
      };
    }
    return { body: {} };
  });

  return { api, getDoc: () => doc, runBodies };
}

test("신고거래량·신고거래대금 조건 전환, 최근 기간 유지, 0 입력 저장 검증 및 저장", async () => {
  const env = setupScreener([WEEKLY_HIGH]);
  const { client } = renderWithProviders(<ScreenerPanel id={null} />);

  await screen.findByText("주봉 신고가");
  fireEvent.click(screen.getByRole("button", { name: /^조건 \d+개 편집$/ }));
  const editor = await screen.findByRole("region", { name: "조건식 편집" });

  fireEvent.click(within(editor).getByRole("button", { name: "조건 1 종류" }));
  const picker = await screen.findByRole("dialog", { name: "조건 1 종류 바꾸기" });
  fireEvent.change(within(picker).getByRole("textbox", { name: "조건 종류 검색" }), { target: { value: "신고거래대금" } });
  fireEvent.click(within(picker).getByRole("button", { name: "신고거래대금" }));
  expect(within(editor).getByRole("button", { name: "조건 1 최근 기간" }).textContent).toBe("4");

  fireEvent.click(within(editor).getByRole("button", { name: "조건 1 최근 기간" }));
  const input1 = within(editor).getByRole("textbox", { name: "조건 1 최근 기간" });
  fireEvent.change(input1, { target: { value: "0" } });
  fireEvent.keyDown(input1, { key: "Enter" });
  expect(within(editor).getByRole("alert").textContent).toContain("1 이상");

  fireEvent.click(within(editor).getByRole("button", { name: "조건 1 최근 기간" }));
  const input2 = within(editor).getByRole("textbox", { name: "조건 1 최근 기간" });
  fireEvent.change(input2, { target: { value: "100" } });
  fireEvent.keyDown(input2, { key: "Enter" });
  fireEvent.click(within(editor).getByRole("button", { name: "저장" }));

  await waitFor(() => expect(env.getDoc().screens[0]!.conditions[0]).toMatchObject({ kind: "new_high", field: "traded_value", recentBars: 100 }));
  client.clear();
});

test("프로그램 순매수와 신고가 조건식을 만들고 실행해 프로그램 열·열 설정을 검증한다", async () => {
  const env = setupScreener([]);
  const { client } = renderWithProviders(<ScreenerPanel id={null} />);

  await screen.findByText(/조건식/);
  fireEvent.click(screen.getByRole("button", { name: "새 조건식" }));
  const editor = await screen.findByRole("region", { name: "조건식 편집" });

  fireEvent.click(within(editor).getByRole("button", { name: /^조건 추가$/ }));
  const addPop1 = await screen.findByRole("dialog", { name: "조건 추가" });
  fireEvent.change(within(addPop1).getByRole("textbox", { name: "조건 종류 검색" }), { target: { value: "프로그램 순매수" } });
  fireEvent.click(within(addPop1).getByRole("button", { name: "프로그램 순매수" }));

  fireEvent.click(within(editor).getByRole("button", { name: /^조건 추가$/ }));
  const addPop2 = await screen.findByRole("dialog", { name: "조건 추가" });
  fireEvent.change(within(addPop2).getByRole("textbox", { name: "조건 종류 검색" }), { target: { value: "신고가" } });
  fireEvent.click(within(addPop2).getByRole("button", { name: "신고가" }));

  fireEvent.click(within(editor).getByRole("button", { name: "저장" }));
  await waitFor(() => expect(env.getDoc().screens).toHaveLength(1));

  fireEvent.keyDown(screen.getByRole("dialog", { name: "조건 편집 창" }), { key: "Enter", ctrlKey: true });
  expect(await screen.findByText("가상교차급증")).toBeTruthy();
  expect(screen.getByText("+17.0억")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "스크리너 열 설정" }));
  const colDialog = await screen.findByRole("dialog", { name: "스크리너 열 설정" });
  expect(within(colDialog).queryByRole("checkbox", { name: "거래대금" })).toBeNull();
  fireEvent.click(within(colDialog).getByRole("checkbox", { name: "고래" }));
  expect(screen.getByRole("columnheader", { name: "고래" })).toBeTruthy();

  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "상승" })).toBeNull();
  client.clear();
});

test("상태 조회 실패 시 오류 알림과 다시 시도 버튼을 보이고 재시도로 복구한다(로컬·공용)", async () => {
  for (const mode of ["local", "public"] as const) {
    useServerModeStore.setState({ kind: mode });
    let failStatus = true;
    let statusCalls = 0;
    let runCalls = 0;
    stubFetch(({ pathname }) => {
      if (pathname === "/api/screener/status") {
        statusCalls += 1;
        if (failStatus) return { status: 500, body: { error: { code: "internal", message: "저장소 점검 중" } } };
        return { body: STATUS };
      }
      if (pathname === "/api/screens") return { body: { revision: 1, screens: [WEEKLY_HIGH] } satisfies Screens };
      if (pathname === "/api/screener/live") runCalls += 1;
      return { body: {} };
    });

    const { client, unmount } = renderWithProviders(<ScreenerPanel id={null} />);
    const alert = await screen.findByRole("alert", { name: "저장소 상태 오류" });
    expect(alert.textContent).toContain("저장소 상태를 읽지 못했습니다");
    expect(alert.textContent).toContain("저장소 점검 중");
    if (mode === "local") {
      await screen.findByText("주봉 신고가");
      expect(runCalls).toBe(0);
    }

    failStatus = false;
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(screen.queryByRole("alert", { name: "저장소 상태 오류" })).toBeNull());
    if (mode === "local") {
      await waitFor(() => expect(runCalls).toBe(1));
    }
    expect(statusCalls).toBeGreaterThanOrEqual(2);
    unmount();
    client.clear();
  }
});

test("공용 모드에서는 처음 받기·업데이트 버튼이 모두 비활성화되고 update API를 호출하지 않는다", async () => {
  useServerModeStore.setState({ kind: "public" });
  let updateCalls = 0;
  let currentStatus: ScreenerStatus = { ...STATUS, lastDay: null, needDay: "2026-11-06" };
  stubFetch(({ pathname }) => {
    if (pathname === "/api/screener/status") return { body: currentStatus };
    if (pathname === "/api/screens") return { body: { revision: 1, screens: [WEEKLY_HIGH] } satisfies Screens };
    if (pathname === "/api/screener/update") {
      updateCalls += 1;
      return { status: 404, body: {} };
    }
    return { body: {} };
  });

  const { client, unmount } = renderWithProviders(<ScreenerPanel id={null} />);
  const firstFetchBtn = await screen.findByRole("button", { name: "처음 받기" });
  expect(firstFetchBtn.hasAttribute("disabled")).toBe(true);
  expect(firstFetchBtn.getAttribute("title")).toBe(PUBLIC_UPDATE_TOOLTIP);

  unmount();
  client.clear();

  currentStatus = { ...STATUS, lastDay: "2026-11-05", needDay: "2026-11-06" };
  const second = renderWithProviders(<ScreenerPanel id={null} />);
  const updateBtn = await screen.findByRole("button", { name: "업데이트" });
  expect(updateBtn.hasAttribute("disabled")).toBe(true);
  expect(updateBtn.getAttribute("title")).toBe(PUBLIC_UPDATE_TOOLTIP);
  expect(updateCalls).toBe(0);
  second.client.clear();
});

test("더한 조건은 바로 앞 조건의 봉 주기를 따른다", async () => {
  setupScreener([WEEKLY_HIGH]);
  const { client } = renderWithProviders(<ScreenerPanel id={null} />);

  await screen.findByText("주봉 신고가");
  fireEvent.click(screen.getByRole("button", { name: /^조건 \d+개 편집$/ }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "조건 추가" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "조건 추가" })).getByRole("button", { name: "등락률" }));
  expect(within(dialog).getByRole("combobox", { name: "조건 2 봉 주기" }).getAttribute("data-value")).toBe("W");
  client.clear();
});

test("실행을 누르지 않아도 열 때와 조건식을 바꿀 때 찾고, 고친 조건은 편집 창을 닫으면 찾는다", async () => {
  const daily: Screen = { ...WEEKLY_HIGH, id: "daily", name: "일봉 신고가", conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 }] };
  const env = setupScreener([WEEKLY_HIGH, daily]);
  const { client } = renderWithProviders(<ScreenerPanel id={null} />);

  await screen.findByText("가상교차급증");
  expect(env.runBodies.map((body) => body.id)).toEqual([WEEKLY_HIGH.id]);
  expect(screen.queryByText(/자동 갱신|초 전|장 마감/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "조건식 고르기" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "일봉 신고가" }));
  await waitFor(() => expect(env.runBodies.map((body) => body.id)).toEqual([WEEKLY_HIGH.id, "daily"]));

  fireEvent.click(screen.getByRole("button", { name: /^조건 \d+개 편집$/ }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "코스닥" }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  expect(env.runBodies).toHaveLength(2);

  fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
  await waitFor(() => expect(env.runBodies).toHaveLength(3));
  expect(env.runBodies[2]?.markets).toEqual(["kosdaq"]);
  await waitFor(() => expect(screen.getByText("가상교차급증")).toBeTruthy());
  client.clear();
});

test("편집 창을 고치지 않고 닫으면 다시 찾지 않는다", async () => {
  const env = setupScreener([WEEKLY_HIGH]);
  const { client } = renderWithProviders(<ScreenerPanel id={null} />);
  await screen.findByText("가상교차급증");
  fireEvent.click(screen.getByRole("button", { name: /^조건 \d+개 편집$/ }));
  const dialog = await screen.findByRole("dialog", { name: "조건 편집 창" });
  fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  expect(env.runBodies).toHaveLength(1);
  client.clear();
});

test("장이 닫혀 쉬는 동안 새 자료가 들어오면 저절로 한 번 다시 찾는다", async () => {
  const env = setupScreener([WEEKLY_HIGH]);
  const { client } = renderWithProviders(<ScreenerPanel id={null} />);
  await screen.findByText("가상교차급증");
  expect(env.runBodies).toHaveLength(1);
  act(() => useScreenerStore.getState().seeStatus({ ...STATUS, lastDay: "2026-11-09" }));
  await waitFor(() => expect(env.runBodies).toHaveLength(2));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  expect(env.runBodies).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /다시 실행/ })).toBeNull();
  client.clear();
});
