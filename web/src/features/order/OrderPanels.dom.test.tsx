// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { marketSocket } from "../../stores/realtime";
import { windowId } from "../../layout/kinds";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { IndicatorSettingsForm } from "../indicator-dialog/IndicatorSettingsForm";
import type { Draft } from "../indicator-dialog/indicatorForm";
import { KiwoomAccountList } from "../system-settings/KiwoomAccountList";
import { MOCK_KEY_NOTICE } from "../system-settings/KiwoomKeyForm";
import { MockBadge } from "../topbar/MockBadge";
import { BookWindow } from "../book/BookWindow";
import { WindowHeadSlotHost } from "../workspace/windowHeadSlot";
import { OrderWindow } from "./OrderWindow";
import type { CurrentAccount } from "./orderAccount";
import { DEFAULT_ORDER_SETTINGS } from "../../layout/windows/orderSettings";
import { pendingWrites } from "./pendingWrites";
import { MOCK_KRX_ONLY_TEXT, REJECT_TEXT } from "./statusText";
import { type OrderWrites, useOrderWrites } from "./useOrderWrites";
import { ACCOUNT, BASE, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";

afterEach(() => {
  marketSocket.stop();
});

resetDomAfterEach();

test("모의투자 환경 배지·탭 제목 접두·KRX 강제·설정 비활성·mock_krx_only 거절·키 입력 숨김을 검증한다", async () => {
  document.title = "vally";
  const env = setupOrderEnv({ environment: "mock" });
  useUiStore.setState((s) => ({
    ...s,
    prefs: { ...s.prefs, orderSettings: { ...DEFAULT_ORDER_SETTINGS, venue: "nxt" } },
  }));

  const { client, unmount } = renderWithProviders(
    <>
      <MockBadge />
      <WindowHeadSlotHost windowId={windowId("order")} slot="tools" />
      <OrderWindow id={windowId("order")} />
      <KiwoomAccountList onOpenIpHelp={() => {}} />
    </>,
  );

  await screen.findByTestId("price-ladder");
  expect(document.title.startsWith("[모의] ")).toBe(true);
  expect(screen.getByTestId("account-mock").textContent).toBe("모의");
  expect(screen.getByTestId("order-window").getAttribute("data-venue")).toBe("krx");
  expect((await screen.findByTestId("mock-key-notice")).textContent).toBe(MOCK_KEY_NOTICE);

  fireEvent.click(screen.getByTestId("order-settings-button"));
  const pop = await screen.findByTestId("order-settings");
  const routes = within(pop).getAllByRole("group", { name: "주문 경로" })[0]!;
  expect((within(routes).getByRole("button", { name: "SOR" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(routes).getByRole("button", { name: "NXT" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(routes).getByRole("button", { name: "KRX" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByTestId("order-route-note").textContent).toBe(MOCK_KRX_ONLY_TEXT);
  fireEvent.keyDown(window, { key: "Escape" });

  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));
  fireEvent.dblClick(document.querySelector(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`)!);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  expect(env.placedBodies()[0]!.venue).toBe("krx");

  env.placeReply = { state: "rejected", reason: "mock_krx_only", orderNo: null };
  fireEvent.dblClick(document.querySelector(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`)!);
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("KRX"));

  client.clear();
  unmount();
  expect(document.title).toBe("vally");
});

test("호가 잔량 히트맵 설정에서 허수 취소·아이스버그 흡수 UI가 제거되고 총잔량 띠 비율 막대 비노출을 검증한다", async () => {
  setupOrderEnv();

  function Probe() {
    const [draft, setDraft] = useState<Draft>({
      form: {
        kind: "quoteDepth",
        text: { source: "priceMax", topLevels: "", maxOpacity: "70", dynamicContrast: "true", aboveBars: "false" },
        enabled: { topLevels: false },
      },
      colors: ["down", "up"],
      width: 2,
      placement: "price",
      barOpacity: 0.7,
    });
    return (
      <>
        <OrderWindow id={windowId("order")} />
        <IndicatorSettingsForm draft={draft} errors={[]} onChange={setDraft} />
      </>
    );
  }

  const { client, container } = renderWithProviders(<Probe />);
  await screen.findByTestId("order-total-ask");
  expect(screen.getByTestId("order-total-bid")).toBeTruthy();
  expect(container.querySelectorAll(".mw-ratio")).toHaveLength(0);
  expect(screen.queryByTestId("order-ofi-bar")).toBeNull();

  expect(screen.queryByRole("switch", { name: "허수 취소 표시" })).toBeNull();
  expect(screen.queryByRole("switch", { name: "아이스버그 흡수 표시" })).toBeNull();
  expect(screen.queryByRole("group", { name: "미시 표기 방식" })).toBeNull();

  const aboveBars = screen.getByRole("switch", { name: "봉 앞에 그리기" });
  expect(aboveBars.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(aboveBars);
  expect(aboveBars.getAttribute("aria-checked")).toBe("true");
  client.clear();
});

test("미체결 패널 취소, 계좌번호 가리기 토글·실패 타이틀, 남은 매도가능 수량 채우기, 설정 프리셋·계좌 전환을 검증한다", async () => {
  const SECOND = "kiwoom:87654321";
  const env = setupOrderEnv({
    openOrders: [openOrder("0000001", "sell", BASE + 500, 50)],
    holdings: [{ code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 120, averagePrice: BASE, currentPrice: BASE, evaluationProfit: 0, profitRateCenti: 0 }],
    ordersStatus: {
      state: "on",
      accountRef: ACCOUNT,
      accountTail: "12",
      message: "켜짐",
      accounts: [
        { keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "on", accountRef: ACCOUNT, accountTail: "12" },
        { keyId: "k2", broker: "kiwoom", alias: "보조", market: false, state: "on", accountRef: SECOND, accountTail: "34" },
      ],
    },
  });

  const { client } = renderWithProviders(
    <>
      <WindowHeadSlotHost windowId={windowId("order")} slot="tools" />
      <OrderWindow id={windowId("order")} />
    </>,
  );
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  const buyQty = await screen.findByTestId("summary-quantity");
  await waitFor(() => {
    fireEvent.click(buyQty);
    expect((screen.getByRole("textbox", { name: "수량" }) as HTMLInputElement).value).toBe("70");
  });
  expect(buyQty.textContent).toBe("수량120주");

  fireEvent.click(screen.getByTestId("account-tab-open"));
  const openRow = await screen.findByTestId("account-open-order");
  fireEvent.click(within(openRow).getByRole("button", { name: "취소" }));
  await waitFor(() => expect(env.commandCalls("cancel")).toBe(1));

  fireEvent.click(screen.getByTestId("order-settings-button"));
  const settingsPop = await screen.findByTestId("order-settings");
  const maskCheck = within(settingsPop).getByRole("switch", { name: /계좌번호 가리기/ });
  fireEvent.click(maskCheck);
  await waitFor(() => expect(screen.getByTestId("account-label").textContent).toContain("1234-5678"));
  fireEvent.click(maskCheck);
  await waitFor(() => expect(screen.getByTestId("account-label").textContent).not.toContain("1234-5678"));
  expect(screen.getByTestId("account-label").title).toContain("****-**12");

  const rateCheck = within(settingsPop).getByRole("switch", { name: /등락률/ });
  fireEvent.click(rateCheck);
  expect(screen.getByTestId("order-window").hasAttribute("data-rate-hidden")).toBe(true);
  fireEvent.click(rateCheck);
  expect(screen.getByTestId("order-window").hasAttribute("data-rate-hidden")).toBe(false);

  const presetInputs = within(settingsPop).getAllByRole("textbox") as HTMLInputElement[];
  fireEvent.change(presetInputs[1]!, { target: { value: "750" } });
  fireEvent.keyDown(presetInputs[1]!, { key: "Enter" });
  await waitFor(() => expect(screen.getByRole("button", { name: "750만" })).toBeTruthy());

  fireEvent.click(screen.getByTestId("account-label"));
  const picker = await screen.findByTestId("account-menu");
  fireEvent.click(within(picker).getByRole("radio", { name: /34/ }));
  await waitFor(() => expect(env.seenAccounts()).toContain(SECOND));
  client.clear();
});

test("10호가창과 호가주문창 설정에서 호가 간격 밀도를 바꾸면 양쪽 창에 함께 반영된다", async () => {
  setupOrderEnv();
  const { client } = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <WindowHeadSlotHost windowId={windowId("order")} slot="tools" />
      <OrderWindow id={windowId("order")} />
    </>,
  );
  await waitFor(() => expect(screen.getAllByTestId("price-ladder")).toHaveLength(2));
  expect(screen.getByTestId("book-window").getAttribute("data-ladder-density")).toBe("compact");
  expect(screen.getByTestId("order-window").getAttribute("data-ladder-density")).toBe("compact");

  fireEvent.click(screen.getByTestId("book-settings-button"));
  const bookPop = await screen.findByTestId("book-settings");
  fireEvent.click(within(bookPop).getByRole("button", { name: "따로 고정" }));
  fireEvent.change(within(bookPop).getByRole("slider", { name: "호가 간격 단계" }), { target: { value: "3" } });
  expect(screen.getByTestId("book-window").getAttribute("data-ladder-density")).toBe("ultra");
  expect(screen.getByTestId("order-window").getAttribute("data-ladder-density")).toBe("ultra");
  fireEvent.change(within(bookPop).getByRole("slider", { name: "호가 간격 단계" }), { target: { value: "4" } });
  expect(screen.getByTestId("book-window").getAttribute("data-ladder-density")).toBe("compact");
  expect(screen.getByTestId("order-window").getAttribute("data-ladder-density")).toBe("compact");
  fireEvent.keyDown(window, { key: "Escape" });

  fireEvent.click(screen.getByTestId("order-settings-button"));
  const orderPop = await screen.findByTestId("order-settings");
  expect(within(orderPop).getByRole("button", { name: "따로 고정" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.change(within(orderPop).getByRole("slider", { name: "호가 간격 단계" }), { target: { value: "6" } });
  expect(screen.getByTestId("book-window").getAttribute("data-ladder-density")).toBe("spacious");
  expect(screen.getByTestId("order-window").getAttribute("data-ladder-density")).toBe("spacious");
  client.clear();
});

test("호가주문창 하나를 닫아도 다른 호가주문창의 낙관적 주문 상태는 유지되고 계좌 전환 시 자기 범위만 정리된다", async () => {
  setupOrderEnv();
  let firstWrites: OrderWrites | null = null;
  let setShowSecond: ((open: boolean) => void) | null = null;
  let setAccount: ((account: CurrentAccount) => void) | null = null;

  const accountA: CurrentAccount = { keyId: "k1", broker: "kiwoom", brokerTag: null, state: "on", ref: ACCOUNT, tail: "12", message: "" };
  const accountB: CurrentAccount = { keyId: "k2", broker: "kiwoom", brokerTag: null, state: "on", ref: "ref-k2", tail: "34", message: "" };

  function SecondWindow({ account }: { account: CurrentAccount }) {
    useOrderWrites(account, "000660", "krx", "order-second");
    return <div data-testid="second-order" />;
  }

  function Harness() {
    const [account, updateAccount] = useState<CurrentAccount>(accountA);
    const [showSecond, updateShowSecond] = useState(true);
    setAccount = updateAccount;
    setShowSecond = updateShowSecond;
    firstWrites = useOrderWrites(account, CODE, "krx", "order-first");
    return showSecond ? <SecondWindow account={account} /> : null;
  }

  const { client } = renderWithProviders(<Harness />);
  expect(screen.getByTestId("second-order")).toBeTruthy();

  act(() => {
    firstWrites!.place({ side: "buy", price: BASE, quantity: 3, confirmHighValue: false, listedWhenIn: 0, requiredAmount: BASE * 3 });
  });
  await waitFor(() => expect(pendingWrites.snapshot().some((write) => write.kind === "placed" && write.code === CODE)).toBe(true));

  act(() => {
    setShowSecond!(false);
  });
  expect(screen.queryByTestId("second-order")).toBeNull();
  expect(pendingWrites.snapshot().some((write) => write.kind === "placed" && write.code === CODE)).toBe(true);

  act(() => {
    setAccount!(accountB);
  });
  expect(pendingWrites.snapshot()).toEqual([]);
  client.clear();
});

test("다시 보내기를 연속 2회 클릭해도 같은 commandId로 한 번만 재전송하고 계좌 전환 시 일반 주문 상태는 초기화된다", async () => {
  const SECOND = "kiwoom:87654321";
  const env = setupOrderEnv({
    ordersStatus: {
      state: "on",
      accountRef: ACCOUNT,
      accountTail: "12",
      message: "주문 사용이 켜져 있습니다",
      accounts: [
        { keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "on", accountRef: ACCOUNT, accountTail: "12" },
        { keyId: "k2", broker: "kiwoom", alias: "보조", market: false, state: "on", accountRef: SECOND, accountTail: "34" },
      ],
    },
  });
  let failures = 2;
  env.customPlaceHandler = (req) => {
    if (failures > 0) {
      failures -= 1;
      return { status: 503, body: { error: { code: "internal", message: "서버가 응답하지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } };
    }
    return {
      body: {
        commandId: String(req.commandId),
        accountRef: ACCOUNT,
        kind: "buy",
        code: CODE,
        venue: "krx",
        quantity: 10,
        price: BASE,
        targetOrderNo: null,
        state: "accepted",
        reason: null,
        orderNo: "ord-retry-ok",
        reconciled: false,
        createdAt: 1_794_186_000,
        updatedAt: 1_794_186_000,
      },
    };
  };

  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  fireEvent.dblClick(document.querySelector(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`)!);
  const firstRetry = await screen.findByTestId("order-status-action");
  expect(env.placedBodies()).toHaveLength(1);

  fireEvent.click(firstRetry);
  fireEvent.click(firstRetry);

  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(env.placedBodies()[1]!.commandId).toBe(env.placedBodies()[0]!.commandId);

  const secondRetry = await screen.findByTestId("order-status-action");
  expect(secondRetry.textContent).toContain("다시 보내기");
  fireEvent.click(secondRetry);
  fireEvent.click(secondRetry);

  await waitFor(() => expect(env.placedBodies()).toHaveLength(3));
  expect(env.placedBodies()[2]!.commandId).toBe(env.placedBodies()[0]!.commandId);
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("접수"));

  fireEvent.click(screen.getByTestId("account-label"));
  const picker = await screen.findByTestId("account-menu");
  fireEvent.click(within(picker).getByRole("radio", { name: /34/ }));

  await waitFor(() => expect(screen.queryByTestId("order-status")).toBeNull());
  expect(env.placedBodies()).toHaveLength(3);

  unmount();
  client.clear();
});

test("주문 조회·잔고·쓰기에서 409 account_changed/orders_off가 오면 주문 상태를 다시 조회해 안내 배너를 보이고 폴링을 멈춘다", async () => {
  const env = setupOrderEnv();
  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));
  expect(env.statusCalls()).toBe(1);

  env.ordersStatus = {
    state: "account_changed",
    accountRef: null,
    accountTail: null,
    message: "확인한 계좌와 지금 계좌가 다릅니다",
    accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "account_changed", accountRef: null, accountTail: null }],
  };
  env.customOpenOrdersHandler = () => ({
    status: 409,
    body: { error: { code: "conflict", message: "확인한 계좌와 지금 계좌가 다릅니다", reason: "account_changed", retryAt: null, manualActionRequired: false } },
  });

  await act(async () => {
    await client.invalidateQueries({ queryKey: ["order"] });
  });

  await waitFor(() => expect(env.statusCalls()).toBe(2));
  await waitFor(() => expect(screen.getByTestId("order-gate").textContent).toContain("확인한 계좌와 지금 계좌가 다릅니다"));
  expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(false);
  expect(screen.queryByTestId("order-status")).toBeNull();

  unmount();
  client.clear();
});

test("주문 쓰기 409 orders_off 및 200 거절 account_changed와 잔고 409 orders_off 모두 주문 상태를 무효화한다", async () => {
  const env = setupOrderEnv();
  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  env.ordersStatus = {
    state: "off",
    accountRef: null,
    accountTail: null,
    message: "주문 사용이 꺼져 있습니다",
    accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "off", accountRef: null, accountTail: null }],
  };
  env.customPlaceHandler = () => ({
    status: 409,
    body: { error: { code: "conflict", message: "주문 사용이 꺼져 있습니다", reason: "orders_off", retryAt: null, manualActionRequired: false } },
  });

  fireEvent.dblClick(document.querySelector(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`)!);
  await waitFor(() => expect(env.statusCalls()).toBe(2));
  await waitFor(() => expect(screen.getByTestId("order-gate").textContent).toContain("주문 사용이 꺼져 있습니다"));

  env.ordersStatus = {
    state: "on",
    accountRef: ACCOUNT,
    accountTail: "12",
    message: "주문 사용이 켜져 있습니다",
    accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "on", accountRef: ACCOUNT, accountTail: "12" }],
  };
  env.customPlaceHandler = null;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["system", "orders"] });
  });
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  env.ordersStatus = {
    state: "account_changed",
    accountRef: null,
    accountTail: null,
    message: "주문을 켠 뒤 계좌가 바뀌었습니다",
    accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "account_changed", accountRef: null, accountTail: null }],
  };
  env.placeReply = { state: "rejected", reason: "account_changed", orderNo: null };
  fireEvent.dblClick(document.querySelector(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`)!);
  await waitFor(() => expect(screen.getByTestId("order-gate").textContent).toContain("주문을 켠 뒤 계좌가 바뀌었습니다"));

  env.ordersStatus = {
    state: "on",
    accountRef: ACCOUNT,
    accountTail: "12",
    message: "주문 사용이 켜져 있습니다",
    accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "on", accountRef: ACCOUNT, accountTail: "12" }],
  };
  env.placeReply = null;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["system", "orders"] });
  });
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  env.ordersStatus = {
    state: "off",
    accountRef: null,
    accountTail: null,
    message: "잔고 조회 시 주문 꺼짐",
    accounts: [{ keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "off", accountRef: null, accountTail: null }],
  };
  env.customBalanceHandler = () => ({
    status: 409,
    body: { error: { code: "conflict", message: "잔고 조회 시 주문 꺼짐", reason: "orders_off", retryAt: null, manualActionRequired: false } },
  });
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["order", ACCOUNT, "balance"] });
  });
  await waitFor(() => expect(screen.getByTestId("order-gate").textContent).toContain("잔고 조회 시 주문 꺼짐"));

  unmount();
  client.clear();
});

test("호가주문 머리는 두 줄이고 설정 단추는 제목줄 tools 슬롯에 아이콘만 둔다", async () => {
  setupOrderEnv({
    nxtEnabled: false,
    holdings: [{ code: CODE, name: "삼성전자", quantity: 100, sellableQuantity: 100, averagePrice: BASE, currentPrice: BASE, evaluationProfit: 0, profitRateCenti: 0 }],
  });
  const { client, container, unmount } = renderWithProviders(
    <>
      <WindowHeadSlotHost windowId={windowId("order")} slot="tools" />
      <OrderWindow id={windowId("order")} />
    </>,
  );

  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(screen.getByTestId("summary-quantity").textContent).toBe("수량100주"));

  const toolsSlot = container.querySelector<HTMLElement>('[data-head-slot="tools"]')!;
  const account = screen.getByTestId("order-account");
  const settingsBtn = screen.getByTestId("order-settings-button");
  expect(toolsSlot.contains(settingsBtn)).toBe(true);
  expect(account.contains(settingsBtn)).toBe(false);
  expect(settingsBtn.textContent).toBe("");
  expect(settingsBtn.getAttribute("aria-label")).toBe("호가주문 설정 · 주문 경로 SOR");
  expect(settingsBtn.getAttribute("title")).toBe("호가주문 설정 · 주문 경로 SOR");
  expect(settingsBtn.hasAttribute("data-warn")).toBe(false);

  const accountBar = container.querySelector<HTMLElement>(".od-account-bar")!;
  const trailing = accountBar.querySelector<HTMLElement>(".win-toolbar-trailing")!;
  expect(trailing.firstElementChild).toBe(screen.getByTestId("summary-buyable"));
  expect(trailing.lastElementChild).toBe(screen.getByTestId("account-label"));

  const summary = screen.getByTestId("order-summary");
  expect(container.querySelector(".od-tabs-row")).toBeNull();
  for (const kind of ["open", "holdings", "fills"] as const) {
    expect(summary.contains(screen.getByTestId(`account-tab-${kind}`))).toBe(true);
  }
  expect(within(screen.getByTestId("summary-quantity")).getByText("수량")).toBeTruthy();
  expect(within(screen.getByTestId("account-tab-holdings")).getByText("보유")).toBeTruthy();
  expect(screen.queryByTestId("order-summary-toggle")).toBeNull();

  act(() => {
    useUiStore.setState((s) => ({
      ...s,
      prefs: { ...s.prefs, orderSettings: { ...s.prefs.orderSettings, venue: "nxt" } },
    }));
  });
  await waitFor(() => expect(settingsBtn.hasAttribute("data-warn")).toBe(true));
  expect(settingsBtn.textContent).toBe("");
  expect(settingsBtn.getAttribute("aria-label")).toBe("호가주문 설정 · 주문 경로 NXT");
  expect(settingsBtn.getAttribute("title")).toBe(REJECT_TEXT.nxt_unavailable);

  unmount();
  client.clear();
});
