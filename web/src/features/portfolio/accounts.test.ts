import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BrokerAccountRef } from "../../api/generated/contract/BrokerAccountRef";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { GatewayRefused } from "../../gateway/orders";
import { FAILURE_RETRY_DELAYS_MS, type PortfolioDeps, type PortfolioOrders, PortfolioAccounts, REFETCH_COALESCE_MS } from "./accounts";

const KIWOOM_A = "kiwoom:1111111111";
const KIWOOM_B = "kiwoom:2222222222";
const KIS = "kis:12345678-01";

const account = (accountRef: string, alias: string, broker: OrdersAccount["broker"]): OrdersAccount => ({ keyId: accountRef, broker, alias, market: false, state: "on", accountRef, accountTail: accountRef.slice(-2) });

const balanceOf = (evaluation: number): TradingBalance => ({
  accountRef: "x",
  holdings: [{ code: "005930", name: "삼성전자", quantity: 10, sellableQuantity: 10, averagePrice: 70_000, currentPrice: 71_000, evaluationProfit: 10_000, profitRateCenti: 143 }],
  creditHoldings: [],
  totalPurchase: 700_000,
  totalEvaluation: evaluation,
  totalProfit: evaluation - 700_000,
});

const power = (deposit: number): TradingOrderable => ({ accountRef: "x", code: "005930", side: "buy", price: 71_000, amount: deposit, quantity: 1, policy: "cash_only", cashAmount: deposit, cashQuantity: 1, marginAmount: null, marginQuantity: null, deposit, unpaid: 0, stockRate: null, accountRate: null, appliedRate: null });

function rig(appOnlyRefused = false) {
  const balances: string[] = [];
  const orderables: string[] = [];
  const watchers = new Map<string, () => void>();
  const failing = new Set<string>();
  const orders: PortfolioOrders = {
    status: async () => ({ state: "on", accountRef: KIWOOM_A, accountTail: "11", message: "", accounts: [account(KIWOOM_A, "주계좌", "kiwoom"), account(KIWOOM_B, "보조", "kiwoom"), account(KIS, "한투 계좌", "kis")] }),
    balance: async (ref) => {
      balances.push(ref ?? "");
      if (ref === KIS && appOnlyRefused) throw new GatewayRefused({ code: "unsupported", manualActionRequired: false });
      if (failing.has(ref ?? "")) throw new Error("끊김");
      return balanceOf(ref === KIWOOM_A ? 720_000 : 730_000);
    },
    orderable: async (ref) => {
      orderables.push(ref ?? "");
      return power(5_000_000);
    },
  };
  const deps: PortfolioDeps = {
    orders: () => orders,
    watch: (target: BrokerAccountRef, onUpdate) => {
      const ref = `${target.broker}:${target.brokerAccount}`;
      watchers.set(ref, onUpdate);
      return () => void watchers.delete(ref);
    },
    directOn: () => true,
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  return { portfolio: new PortfolioAccounts(deps), balances, orderables, watchers, failing };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_764_460_800_000);
});
afterEach(() => vi.useRealTimers());

test("처음 열면 모든 계좌의 잔고를 한꺼번에 받고 예수금을 함께 채운다", async () => {
  const { portfolio, balances } = rig();
  const starting = portfolio.start();
  await vi.advanceTimersByTimeAsync(0);
  await starting;
  expect([...balances].sort()).toEqual([KIS, KIWOOM_A, KIWOOM_B].sort());
  const views = portfolio.getSnapshot().accounts;
  expect(views.map((view) => [view.alias, view.balance?.totalEvaluation ?? null, view.deposit])).toEqual([["주계좌", 720_000, 5_000_000], ["보조", 730_000, 5_000_000], ["한투 계좌", 730_000, 5_000_000]]);
  expect(views.every((view) => view.fetchedAt === 1_764_460_800_000 && !view.failed)).toBe(true);
});

test("계좌 사건이 온 계좌만 250ms로 묶어 한 번 다시 받는다", async () => {
  const { portfolio, balances, watchers } = rig();
  await portfolio.start();
  balances.length = 0;
  const others = portfolio.getSnapshot().accounts.filter((view) => view.ref !== KIWOOM_A);
  watchers.get(KIWOOM_A)!();
  watchers.get(KIWOOM_A)!();
  watchers.get(KIWOOM_A)!();
  await vi.advanceTimersByTimeAsync(REFETCH_COALESCE_MS - 1);
  expect(balances).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(balances).toEqual([KIWOOM_A]);
  expect(portfolio.getSnapshot().accounts.filter((view) => view.ref !== KIWOOM_A)).toEqual(others);
  expect(portfolio.getSnapshot().accounts.filter((view) => view.ref !== KIWOOM_A).every((view, index) => view === others[index])).toBe(true);
});

test("받기에 실패한 계좌는 마지막 값을 그대로 두고 실패로만 표시한다", async () => {
  const { portfolio, failing, watchers } = rig();
  await portfolio.start();
  const last = portfolio.getSnapshot().accounts[0]!;
  failing.add(KIWOOM_A);
  watchers.get(KIWOOM_A)!();
  await vi.advanceTimersByTimeAsync(REFETCH_COALESCE_MS);
  const after = portfolio.getSnapshot().accounts[0]!;
  expect(after.failed).toBe(true);
  expect(after.balance).toBe(last.balance);
  expect(after.deposit).toBe(5_000_000);
  expect(after.fetchedAt).toBe(last.fetchedAt);
  failing.delete(KIWOOM_A);
  watchers.get(KIWOOM_A)!();
  await vi.advanceTimersByTimeAsync(REFETCH_COALESCE_MS);
  expect(portfolio.getSnapshot().accounts[0]!.failed).toBe(false);
});

test("앱 전용 계좌는 값이 오면 값을, 지원하지 않는다는 답이면 오류가 아닌 안내 줄이 된다", async () => {
  const refused = rig(true);
  await refused.portfolio.start();
  const guide = refused.portfolio.getSnapshot().accounts.find((view) => view.ref === KIS)!;
  expect([guide.appOnly, guide.balance, guide.unsupported, guide.failed]).toEqual([true, null, true, false]);
  expect(refused.watchers.has(KIS)).toBe(false);

  const readable = rig(false);
  await readable.portfolio.start();
  const value = readable.portfolio.getSnapshot().accounts.find((view) => view.ref === KIS)!;
  expect([value.appOnly, value.balance?.totalEvaluation, value.unsupported]).toEqual([true, 730_000, false]);
});

test("폴링이 없다. 사건이 없으면 열 시간이 지나도 조회가 늘지 않는다", async () => {
  const { portfolio, balances, orderables } = rig();
  await portfolio.start();
  const calls = balances.length + orderables.length;
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(balances.length + orderables.length).toBe(calls);
  expect(vi.getTimerCount()).toBe(0);
});

test("끝내면 사건 구독과 대기 중인 다시 받기가 모두 사라진다", async () => {
  const { portfolio, balances, watchers } = rig();
  await portfolio.start();
  watchers.get(KIWOOM_B)!();
  portfolio.stop();
  expect(watchers.size).toBe(0);
  balances.length = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(balances).toEqual([]);
  expect(portfolio.getSnapshot().phase).toBe("loading");
});

test("목록을 다시 읽으면 새 계좌만 받고 있던 계좌의 값은 그대로 둔다", async () => {
  const { portfolio, balances } = rig();
  await portfolio.start();
  const first = portfolio.getSnapshot().accounts;
  balances.length = 0;
  await portfolio.reload();
  expect(balances).toEqual([]);
  expect(portfolio.getSnapshot().accounts.every((view, index) => view === first[index])).toBe(true);
});

test("받기가 실패하면 정해진 간격으로 세 번까지만 다시 받고 사건이 오면 처음부터 다시 센다", async () => {
  const { portfolio, balances, failing, watchers } = rig();
  failing.add(KIWOOM_A);
  await portfolio.start();
  const reads = () => balances.filter((ref) => ref === KIWOOM_A).length;
  expect(reads()).toBe(1);
  let elapsed = 0;
  for (const [index, delay] of FAILURE_RETRY_DELAYS_MS.entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(reads()).toBe(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(index + 2);
    elapsed += delay;
  }
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(reads()).toBe(FAILURE_RETRY_DELAYS_MS.length + 1);
  expect(portfolio.getSnapshot().accounts[0]!.failed).toBe(true);
  failing.delete(KIWOOM_A);
  watchers.get(KIWOOM_A)!();
  await vi.advanceTimersByTimeAsync(REFETCH_COALESCE_MS);
  expect(portfolio.getSnapshot().accounts[0]!.failed).toBe(false);
  expect(elapsed).toBe(22_000);
  expect(vi.getTimerCount()).toBe(0);
});

test("처음 실패한 계좌는 목록을 다시 읽을 때 재시도되고, 진행 중 조회는 다른 계좌의 reload에 버려지지 않는다", async () => {
  const { portfolio, balances, failing } = rig();
  failing.add(KIWOOM_A);
  await portfolio.start();
  for (const delay of FAILURE_RETRY_DELAYS_MS) await vi.advanceTimersByTimeAsync(delay);
  expect(portfolio.getSnapshot().accounts[0]!.failed).toBe(true);
  expect(balances.filter((ref) => ref === KIWOOM_A)).toHaveLength(FAILURE_RETRY_DELAYS_MS.length + 1);

  failing.delete(KIWOOM_A);
  balances.length = 0;
  await portfolio.reload();
  expect(balances).toEqual([KIWOOM_A]);
  expect(portfolio.getSnapshot().accounts[0]).toMatchObject({ failed: false, fetchedAt: expect.any(Number) });
  expect(portfolio.getSnapshot().accounts[0]!.balance?.totalEvaluation).toBe(720_000);

  let releaseA!: (balance: TradingBalance) => void;
  let currentAccounts = [account(KIWOOM_A, "주계좌", "kiwoom")];
  const racingOrders: PortfolioOrders = {
    status: async () => ({ state: "on", accountRef: KIWOOM_A, accountTail: "11", message: "", accounts: currentAccounts }),
    balance: (ref) =>
      ref === KIWOOM_A
        ? new Promise<TradingBalance>((resolve) => {
            releaseA = resolve;
          })
        : Promise.resolve(balanceOf(730_000)),
    orderable: async () => power(5_000_000),
  };
  const racing = new PortfolioAccounts({
    orders: () => racingOrders,
    watch: () => () => undefined,
    directOn: () => true,
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  const starting = racing.start();
  await Promise.resolve();
  currentAccounts = [account(KIWOOM_A, "주계좌", "kiwoom"), account(KIWOOM_B, "보조", "kiwoom")];
  const reloading = racing.reload();
  releaseA(balanceOf(720_000));
  await Promise.all([starting, reloading]);
  const byRef = new Map(racing.getSnapshot().accounts.map((view) => [view.ref, view]));
  expect(byRef.get(KIWOOM_A)?.balance?.totalEvaluation).toBe(720_000);
  expect(byRef.get(KIWOOM_B)?.balance?.totalEvaluation).toBe(730_000);
  racing.stop();
});

test("데스크톱 앱 안에서는 한투 계좌도 앱 전용 잠금이 풀려 잔고를 읽고 변동을 감시한다", async () => {
  const hadWindow = "window" in globalThis;
  const prevWindow = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: {} }, configurable: true, writable: true });
  try {
    const appRig = rig(false);
    await appRig.portfolio.start();
    const kis = appRig.portfolio.getSnapshot().accounts.find((view) => view.ref === KIS)!;
    expect([kis.appOnly, kis.balance?.totalEvaluation, kis.unsupported]).toEqual([false, 730_000, false]);
    expect(appRig.watchers.has(KIS)).toBe(true);
    appRig.portfolio.stop();
  } finally {
    if (hadWindow) Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
    else Reflect.deleteProperty(globalThis, "window");
  }
});
