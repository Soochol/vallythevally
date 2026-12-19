// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { capabilitiesOf } from "../../orders/order/orderCapabilities";
import * as ordersStart from "../../orders/start";
import { useUiStore } from "../../stores/ui";
import { marketSocket } from "../../stores/realtime";
import { createTestQueryClient } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import * as bookReplay from "../book-replay/useBookReplay";
import type { BookLevel, LadderQuotes } from "../market-window/ladder";
import { FALLBACK_NOTICE } from "./orderAccount";
import { ACCOUNT, BASE, CODE, defaultOrdersStatus, type OrderTestEnv, setupOrderEnv } from "./orderTestHarness";
import { REPLAY_LOCKED_TEXT, REPLAY_UNLOCK_LABEL, STALE_BOOK_TEXT } from "./statusText";
import { type OrderSession, type OrderSessionMarket, type SessionEntry, useOrderSession, useOrderSessionAccount } from "./useOrderSession";

resetDomAfterEach();

const ID = windowId("order");
const levelAt = (price: number): BookLevel => ({ price, quantity: 100, change: 0 });
const ASKS = [levelAt(BASE + 100), levelAt(BASE + 200)];
const BIDS = [levelAt(BASE), levelAt(BASE - 100)];
const LIVE_QUOTES: LadderQuotes = { asks: ASKS, bids: BIDS, lastPrice: BASE, previousClose: BASE };

const marketOf = (overrides: Partial<OrderSessionMarket> = {}): OrderSessionMarket => ({
  feed: { lastPrice: BASE, previousClose: BASE, receiving: true, rejected: null },
  liveQuotes: LIVE_QUOTES,
  replayLocked: false,
  symbolInfo: undefined,
  replay: { kind: "live" },
  replayEnabled: false,
  closingNote: null,
  feedClosed: false,
  ...overrides,
});

const LADDER_ENTRY: SessionEntry = { quantity: 10, buyRatio: null, onBuyRatioSpent: () => {} };
const FORM_ENTRY: SessionEntry = { quantity: 10 };

const placeFromLadder = (session: OrderSession) => session.commands.place("buy", BASE);
const placeFromForm = (session: OrderSession) =>
  session.commands.placeTyped({ side: "buy", orderType: "limit", price: BASE, quantity: 10 }, { ask1: BASE + 100, bid1: BASE, upperLimit: null, referencePrice: BASE });

const WINDOWS = [
  ["호가주문창", LADDER_ENTRY, placeFromLadder],
  ["일반주문창", FORM_ENTRY, placeFromForm],
] as const;

interface Props {
  readonly market: OrderSessionMarket;
  readonly entry: SessionEntry;
}

function useSession({ market, entry }: Props): OrderSession {
  const account = useOrderSessionAccount(ID, CODE);
  return useOrderSession(account, { id: ID, code: CODE, market, entry });
}

function renderSession(entry: SessionEntry = LADDER_ENTRY, market: OrderSessionMarket = marketOf()) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook((props: Props) => useSession(props), { wrapper, initialProps: { market, entry } });
}

async function renderReady(entry: SessionEntry = LADDER_ENTRY) {
  const view = renderSession(entry);
  await waitFor(() => {
    expect(view.result.current.writable).toBe(true);
    expect(view.result.current.data.capacity.buying).not.toBeNull();
  });
  return view;
}

let env: OrderTestEnv;
let lockedNow = false;
let exitReplay: ReturnType<typeof vi.fn<typeof bookReplay.exitOrderLock>>;

beforeEach(() => {
  env = setupOrderEnv();
  lockedNow = false;
  vi.spyOn(bookReplay, "isOrderLockedNow").mockImplementation(() => lockedNow);
  exitReplay = vi.fn<typeof bookReplay.exitOrderLock>();
  vi.spyOn(bookReplay, "exitOrderLock").mockImplementation(exitReplay);
});

afterEach(() => {
  marketSocket.stop();
});

describe("주문 계좌와 주문 경로 안내", () => {
  test("고른 계좌가 목록에 없으면 시세 키 계좌로 돌아갔다고 알리고 저장한 계좌를 지운다", async () => {
    const ui = useUiStore.getState();
    ui.setOrderSettings({ ...ui.prefs.orderSettings, account: "kiwoom:99999999" });
    const view = renderSession();

    await waitFor(() => expect(view.result.current.statusBar.status?.text).toBe(FALLBACK_NOTICE));
    expect(view.result.current.accountRef).toBe(ACCOUNT);
    expect(useUiStore.getState().prefs.orderSettings.account).toBeNull();
  });

  test("계좌가 고른 주문 경로를 지원하지 않으면 되는 경로로 바꾸고 그 사실을 알린다", async () => {
    vi.spyOn(ordersStart.ordersRuntime()!.orders, "capabilitiesOf").mockReturnValue({ ...capabilitiesOf("kiwoom"), venues: ["krx"] });
    const view = renderSession();

    await waitFor(() => expect(view.result.current.statusBar.status?.text).toBe("이 계좌는 SOR 경로를 지원하지 않아 KRX로 바꿨습니다"));
    expect(view.result.current.route.venue).toBe("krx");
  });
});

describe("주문할 수 있는지", () => {
  test("주문 사용이 꺼진 계좌는 쓸 수 없고 주문할 수 없다", async () => {
    env.ordersStatus = { ...defaultOrdersStatus(), state: "off", message: "주문 사용이 꺼져 있습니다", accounts: defaultOrdersStatus().accounts.map((account) => ({ ...account, state: "off" })) };
    const view = renderSession();

    await waitFor(() => expect(view.result.current.access.reason).toBe("주문 사용이 꺼져 있습니다"));
    expect(view.result.current.writable).toBe(false);
    expect(view.result.current.canOrder).toBe(false);
  });

  test("호가 복기로 잠긴 동안은 쓸 수 있는 계좌여도 주문할 수 없다", async () => {
    const view = await renderReady();
    expect(view.result.current.canOrder).toBe(true);

    view.rerender({ market: marketOf({ replayLocked: true }), entry: LADDER_ENTRY });
    expect(view.result.current.writable).toBe(true);
    expect(view.result.current.canOrder).toBe(false);
  });
});

describe("호가 복기 잠금", () => {
  test.each(WINDOWS)("%s: 보내는 사이 잠기면 주문을 내지 않고 실시간 복귀 단추가 있는 문구를 보이며 잠금이 풀리면 지운다", async (_window, entry, send) => {
    const view = await renderReady(entry);

    await act(async () => {
      send(view.result.current);
      lockedNow = true;
      view.rerender({ market: marketOf({ replayLocked: true }), entry });
    });

    const status = view.result.current.statusBar.status;
    expect(status).toMatchObject({ text: REPLAY_LOCKED_TEXT, action: { label: REPLAY_UNLOCK_LABEL } });
    expect(env.placedBodies()).toHaveLength(0);
    act(() => status!.action!.run());
    expect(exitReplay).toHaveBeenCalledWith(CODE, ID);

    lockedNow = false;
    view.rerender({ market: marketOf(), entry });
    expect(view.result.current.statusBar.status).toBeNull();
  });

  test.each(WINDOWS)("%s: 잠긴 동안 누르면 실시간 복귀 단추가 있는 문구를 보인다", async (_window, entry, send) => {
    const view = await renderReady(entry);
    view.rerender({ market: marketOf({ replayLocked: true }), entry });

    act(() => send(view.result.current));

    expect(view.result.current.statusBar.status).toMatchObject({ text: REPLAY_LOCKED_TEXT, action: { label: REPLAY_UNLOCK_LABEL } });
    expect(env.placedBodies()).toHaveLength(0);
  });

  test("잠기면 열린 주문 확인 창을 닫고, 다시 그려지기 전에 잠겨도 확인 창에서 주문이 나가지 않는다", async () => {
    const ui = useUiStore.getState();
    ui.setOrderSettings({ ...ui.prefs.orderSettings, confirmOrders: true });
    const view = await renderReady();

    act(() => placeFromLadder(view.result.current));
    expect(view.result.current.commands.confirm).not.toBeNull();
    view.rerender({ market: marketOf({ replayLocked: true }), entry: LADDER_ENTRY });
    expect(view.result.current.commands.confirm).toBeNull();
    view.rerender({ market: marketOf(), entry: LADDER_ENTRY });
    expect(view.result.current.commands.confirm).toBeNull();

    act(() => placeFromLadder(view.result.current));
    const request = view.result.current.commands.confirm!;
    lockedNow = true;
    await act(async () => {
      request.run();
      view.rerender({ market: marketOf({ replayLocked: true }), entry: LADDER_ENTRY });
    });

    expect(env.placedBodies()).toHaveLength(0);
    expect(view.result.current.statusBar.status).toMatchObject({ text: REPLAY_LOCKED_TEXT, action: { label: REPLAY_UNLOCK_LABEL } });
  });
});

test.each(WINDOWS)("%s: 호가가 멈춘 동안 낸 신규 주문 문구는 호가가 다시 들어오면 지운다", async (_window, entry, send) => {
  const view = await renderReady(entry);
  const silent = marketOf({ feed: { lastPrice: BASE, previousClose: BASE, receiving: false, rejected: null } });
  view.rerender({ market: silent, entry });

  act(() => send(view.result.current));
  expect(view.result.current.statusBar.status?.text).toBe(STALE_BOOK_TEXT);
  expect(env.placedBodies()).toHaveLength(0);

  view.rerender({ market: marketOf(), entry });
  expect(view.result.current.statusBar.status).toBeNull();
});

test.each([
  ["현재가", { lastPrice: 70_500, previousClose: BASE }, LIVE_QUOTES, 70_500],
  ["현재가가 없으면 기준가", { lastPrice: null, previousClose: BASE }, LIVE_QUOTES, BASE],
  ["둘 다 없으면 호가의 현재가", { lastPrice: null, previousClose: null }, { ...LIVE_QUOTES, lastPrice: 70_300 }, 70_300],
  ["호가에 현재가가 없으면 최우선 매수호가", { lastPrice: null, previousClose: null }, { ...LIVE_QUOTES, lastPrice: null, previousClose: null }, BASE],
  ["매수호가도 없으면 최우선 매도호가", { lastPrice: null, previousClose: null }, { asks: ASKS, bids: [], lastPrice: null, previousClose: null }, BASE + 100],
  ["호가도 없으면 없음", { lastPrice: null, previousClose: null }, null, null],
] as const)("기준 가격은 %s", (_case, prices, liveQuotes, expected) => {
  const view = renderSession(FORM_ENTRY, marketOf({ feed: { ...prices, receiving: true, rejected: null }, liveQuotes }));
  expect(view.result.current.referencePrice).toBe(expected);
});
