// @vitest-environment happy-dom
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { AccountView, PortfolioSnapshot } from "./accounts";
import { APP_ONLY_TEXT, type Connection, PORTFOLIO_TEXTS } from "./connection";
import { PortfolioView } from "./PortfolioView";

resetDomAfterEach();

const holding = (code: string, quantity: number, averagePrice: number, currentPrice: number): TradingHolding => ({ code, name: code === "005930" ? "삼성전자" : "SK하이닉스", quantity, sellableQuantity: quantity, averagePrice, currentPrice, evaluationProfit: (currentPrice - averagePrice) * quantity, profitRateCenti: null });

const view = (ref: string, alias: string, holdings: TradingHolding[], over: Partial<AccountView> = {}): AccountView => ({
  ref,
  target: { broker: "kiwoom", brokerAccount: ref.split(":")[1]! },
  keyId: ref,
  alias,
  tail: ref.slice(-2),
  broker: "kiwoom",
  brokerTag: null,
  appOnly: false,
  balance: { accountRef: ref, holdings, creditHoldings: [], totalPurchase: 0, totalEvaluation: holdings.reduce((sum, item) => sum + item.currentPrice * item.quantity, 0), totalProfit: holdings.reduce((sum, item) => sum + item.evaluationProfit, 0), estimatedAsset: null },
  deposit: 3_000_000,
  fetchedAt: Date.now() - 5_000,
  failed: false,
  unsupported: false,
  ...over,
});

const guideView = view("kis:12345678-01", "한투 계좌", [], { broker: "kis", appOnly: true, balance: null, deposit: null, fetchedAt: null, unsupported: true, tail: "01" });

function mount(accounts: AccountView[], connections: Record<string, Connection>, onOpen = vi.fn()) {
  const snapshot: PortfolioSnapshot = { phase: "ready", accounts };
  renderWithProviders(<PortfolioView snapshot={snapshot} connections={connections} onOpen={onOpen} />);
  return onOpen;
}

const TWO = [view("kiwoom:1111111100", "주계좌", [holding("005930", 10, 70_000, 71_000)]), view("kiwoom:2222222200", "보조", [holding("005930", 30, 74_000, 71_000), holding("000660", 5, 100_000, 120_000)])];

test("합계 줄과 계좌 줄에 총평가·손익·예수금·연결 배지·자료 나이가 있고 같은 종목은 한 줄로 합쳐진다", () => {
  mount(TWO, { "kiwoom:1111111100": "connected", "kiwoom:2222222200": "connected" });
  expect(screen.getByTestId("portfolio-total-evaluation").textContent).toBe("3,440,000원");
  expect(screen.getByTestId("portfolio-total-deposit").textContent).toBe("6,000,000원");
  const lines = screen.getAllByTestId("portfolio-account");
  expect(lines).toHaveLength(2);
  expect(within(lines[0]!).getByText("주계좌")).toBeTruthy();
  expect(within(lines[0]!).getByTestId("portfolio-evaluation").textContent).toBe("710,000원");
  expect(within(lines[0]!).getByTestId("portfolio-deposit").textContent).toBe("3,000,000원");
  expect(within(lines[0]!).getByTestId("portfolio-connection").textContent).toBe("연결됨");
  expect(within(lines[0]!).getByTestId("portfolio-age").textContent).toMatch(/^\d+초 전$/);
  expect(screen.getAllByTestId("portfolio-holding").map((row) => row.getAttribute("data-code"))).toEqual(["005930", "000660"]);
});

test("끊긴 계좌는 마지막 값을 흐리게 두고 끊김 문구에 값의 나이가 붙는다", () => {
  mount(TWO, { "kiwoom:1111111100": "lost", "kiwoom:2222222200": "reauth" });
  const lines = screen.getAllByTestId("portfolio-account");
  expect(lines[0]!.hasAttribute("data-dim")).toBe(true);
  expect(within(lines[0]!).getByTestId("portfolio-connection").textContent).toMatch(/^연결 끊김 · \d\d:\d\d 전 값$/);
  expect(within(lines[0]!).getByTestId("portfolio-evaluation").textContent).toBe("710,000원");
  expect(within(lines[1]!).getByTestId("portfolio-connection").textContent).toBe("다시 연결 필요");
});

test("앱 전용 계좌는 값을 읽지 못하면 안내 한 줄만 보이고 오류 표시는 없다", () => {
  mount([...TWO, guideView], { "kiwoom:1111111100": "connected", "kiwoom:2222222200": "connected", [guideView.ref]: "lost" });
  const line = screen.getAllByTestId("portfolio-account")[2]!;
  expect(within(line).getByTestId("portfolio-app-only").textContent).toBe(APP_ONLY_TEXT);
  expect(within(line).queryByTestId("portfolio-connection")).toBeNull();
  expect(within(line).queryByTestId("portfolio-evaluation")).toBeNull();
});

test("종목을 가진 계좌가 하나면 바로 열고 둘 이상이면 계좌를 고르게 한 뒤 고른 계좌로 연다", () => {
  const onOpen = mount(TWO, { "kiwoom:1111111100": "connected", "kiwoom:2222222200": "connected" });
  const rows = screen.getAllByTestId("portfolio-holding");
  fireEvent.click(within(rows[1]!).getByRole("button"));
  expect(onOpen).toHaveBeenCalledWith("000660", "kiwoom:2222222200");
  onOpen.mockClear();
  fireEvent.click(within(rows[0]!).getByRole("button"));
  expect(onOpen).not.toHaveBeenCalled();
  const items = within(screen.getByTestId("portfolio-pick")).getAllByTestId("portfolio-pick-item");
  expect(items.map((item) => item.getAttribute("data-ref"))).toEqual(["kiwoom:1111111100", "kiwoom:2222222200"]);
  fireEvent.click(items[1]!);
  expect(onOpen).toHaveBeenCalledWith("005930", "kiwoom:2222222200");
  expect(screen.queryByTestId("portfolio-pick")).toBeNull();
});

test("앱 전용 계좌가 가진 종목은 계좌 목록에 보이되 고를 수 없다", () => {
  const kis = view("kis:12345678-01", "한투 계좌", [holding("005930", 3, 70_000, 71_000)], { broker: "kis", appOnly: true, tail: "01" });
  const onOpen = mount([TWO[0]!, kis], { "kiwoom:1111111100": "connected", [kis.ref]: "connected" });
  fireEvent.click(within(screen.getByTestId("portfolio-holding")).getByRole("button"));
  expect(screen.getAllByTestId("portfolio-pick-item")).toHaveLength(1);
  expect(screen.getByTestId("portfolio-pick-locked").textContent).toContain("이 계좌는 데스크톱 앱에서 주문할 수 있습니다");
  expect(onOpen).not.toHaveBeenCalled();
});

test("주문 단추가 없고 화면 문구에 증권사 코드·점검·장애 표현이 없다", () => {
  mount([...TWO, guideView], { "kiwoom:1111111100": "lost", "kiwoom:2222222200": "reauth", [guideView.ref]: "lost" });
  expect(screen.queryAllByRole("button", { name: /^(매수|매도|주문)/ })).toEqual([]);
  const text = screen.getByTestId("portfolio-window").textContent ?? "";
  expect(text).not.toMatch(/8005|8050|1904|점검|장애/);
  for (const sentence of PORTFOLIO_TEXTS) {
    expect(sentence).not.toMatch(/키움|한투|한국투자|8005|8050|1904|점검|장애/);
  }
});
