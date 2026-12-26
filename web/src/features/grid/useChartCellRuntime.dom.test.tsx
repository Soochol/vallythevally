// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { StrictMode, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiErrorReason } from "../../api/generated/ApiErrorReason";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { ApiRequestError } from "../../api/http";
import { UPSTREAM_MAINTENANCE } from "../../api/outage/upstreamOutage";
import type { CellStatus, ChartController } from "../../chart/ChartController";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useChartCellRuntime } from "./useChartCellRuntime";

const CONNECTED: KiwoomLinkStatus = {
  environment: "real",
  keySource: "file",
  appKeyTail: "1234",
  registeredIp: null,
  credentialId: null,
  state: "connected",
  problem: null,
  message: "키움에 연결되어 있습니다",
  retryAt: null,
  needsAcknowledgement: false,
  step: null,
  tokenExpiresAt: null,
  realtimeRegistered: 0,
  symbolCount: 2800,
  atStart: "connects",
};

const CONNECTING: KiwoomLinkStatus = {
  ...CONNECTED,
  state: "connecting",
  message: "연결 중",
};

const LATEST_BAR = { t: 1_700_000_000, o: 70_000, h: 71_000, l: 69_000, c: 70_500, v: 1_000 };

type Runtime = ReturnType<typeof useChartCellRuntime>;

function Harness({
  status,
  reload,
  symbol,
  seen,
}: {
  status: CellStatus;
  reload: () => void;
  symbol: string;
  seen: { current: Runtime | null };
}) {
  const sectionEl = useRef<HTMLElement>(null);
  const ctl = useRef<ChartController | null>({
    reload,
    setFinancials: () => {},
    setViTimes: () => {},
    setExpectedQuote: () => {},
    setPreviousClose: () => {},
    setTheme: () => {},
    setTickReplay: () => {},
    subscribePointedBar: () => () => {},
  } as unknown as ChartController);
  seen.current = useChartCellRuntime({
    cellId: windowId("cell-1"),
    ctl,
    sectionEl,
    symbol,
    venue: "combined",
    period: "D",
    chartSettings: SAVED_CHART_BASE_SETTINGS,
    status,
    visible: true,
    onOpenSearch: () => {},
  });
  return <section ref={sectionEl} />;
}

function mountCell(initial: CellStatus) {
  const reload = vi.fn();
  const seen: { current: Runtime | null } = { current: null };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (status: CellStatus, symbol: string) => (
    <QueryClientProvider client={client}>
      <StrictMode>
        <Harness status={status} reload={reload} symbol={symbol} seen={seen} />
      </StrictMode>
    </QueryClientProvider>
  );
  const view = render(tree(initial, "005930"));
  return { reload, seen, show: (status: CellStatus, symbol = "005930") => view.rerender(tree(status, symbol)) };
}

const connect = () =>
  act(() => {
    useKiwoomLinkStore.setState({ status: CONNECTED });
  });

const failure = (reason: ApiErrorReason, manualActionRequired = false) =>
  new ApiRequestError("kiwoom_unavailable", "실패", { reason, manualActionRequired });

const failedWith = (reason: ApiErrorReason, manualActionRequired = false): CellStatus => ({
  kind: "error",
  error: failure(reason, manualActionRequired),
});

const LOADING: CellStatus = { kind: "loading" };

const errored = (error: ApiRequestError): CellStatus => ({ kind: "error", error });

const TRANSIENT = [
  ["kiwoom_timeout", failure("kiwoom_timeout")],
  ["network", new ApiRequestError("network", "서버에 닿지 못했습니다")],
] as const;

const PERMANENT = [
  ["manualActionRequired auth_blocked", failure("auth_blocked", true)],
  ["auth_blocked", failure("auth_blocked")],
  ["unknown_symbol", new ApiRequestError("unknown_symbol", "종목을 찾을 수 없습니다")],
  ["symbol_mismatch", failure("symbol_mismatch")],
] as const;

const ready = (refreshError?: ApiRequestError): CellStatus => ({
  kind: "ready",
  latest: LATEST_BAR,
  prev: null,
  isCurrent: true,
  olderError: null,
  olderLoading: false,
  historyEnd: null,
  ...(refreshError ? { refreshError } : {}),
});

beforeEach(() => {
  installDomShims();
  useKiwoomLinkStore.setState({ status: null, source: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("useChartCellRuntime 연결 재시도 순수성", () => {
  it("초기 link=null 로딩 후 connected 상태에서 도착한 영구 오류에서는 reload()를 부르지 않는다", () => {
    const cell = mountCell(LOADING);
    connect();
    cell.show(failedWith("auth_blocked", true));
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it("연결 전 실패 상태였다가 connected가 되면 reload()를 한 번 호출한다", () => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(failedWith("kiwoom_unreachable"));
    connect();
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });

  it.each(TRANSIENT)("연결 전에 일시 오류(%s)로 실패했으면 connected가 될 때 reload()를 한 번 호출한다", (_name, error) => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(errored(error));
    connect();
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });

  it.each(TRANSIENT)("연결 전에 시작한 로딩이 connected 뒤 일시 오류(%s)로 끝나면 reload()를 한 번 호출한다", (_name, error) => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(LOADING);
    connect();
    cell.show(errored(error));
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });

  it.each(PERMANENT)("연결 전에 영구 오류(%s)로 실패했으면 connected가 되어도 reload()를 부르지 않는다", (_name, error) => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(errored(error));
    connect();
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it.each(PERMANENT)("연결 전에 시작한 로딩이 connected 뒤 영구 오류(%s)로 끝나면 reload()를 부르지 않는다", (_name, error) => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(LOADING);
    connect();
    cell.show(errored(error));
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it.each(["not_connected", "kiwoom_unreachable"] as const)(
    "연결 전에 시작한 로딩이 connected 직후 503(%s)으로 실패하면 reload()를 한 번 호출한다",
    (reason) => {
      useKiwoomLinkStore.setState({ status: CONNECTING });
      const cell = mountCell(LOADING);
      connect();
      expect(cell.reload).toHaveBeenCalledTimes(0);
      cell.show(failedWith(reason));
      expect(cell.reload).toHaveBeenCalledTimes(1);
    },
  );

  it("연결 뒤 첫 요청이 끝나기 전에 종목을 바꾸면 새 종목의 실패에서는 reload()를 부르지 않는다", () => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(LOADING);
    connect();
    cell.show(LOADING, "000660");
    cell.show(failedWith("kiwoom_unreachable"), "000660");
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it("연결 전에 종목을 바꿔도 새 종목의 로딩은 connected 직후 실패에서 reload()를 한 번 호출한다", () => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(LOADING);
    cell.show(LOADING, "000660");
    connect();
    cell.show(failedWith("not_connected"), "000660");
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });

  it("연결 전 실패 뒤 loading으로 전환하면 재시도 플래그가 초기화되어 연결 후 영구 오류에서 reload()를 부르지 않는다", () => {
    const cell = mountCell(failedWith("kiwoom_unreachable"));
    cell.show(LOADING);
    connect();
    cell.show(failedWith("auth_blocked", true));
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it("connected 이후 ready를 거친 뒤 발생한 오류(origin/main과 동일)에서는 reload()를 부르지 않는다", () => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(LOADING);
    connect();
    cell.show(ready());
    cell.show(failedWith("kiwoom_unreachable"));
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it("연결 전 refreshError가 있는 ready였다가 connected가 되면 reload()를 한 번 호출한다", () => {
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const cell = mountCell(ready(failure("kiwoom_unreachable")));
    connect();
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });
});

describe("useChartCellRuntime 한도 뒤 자동 재적재", () => {
  const START = 1_800_000_000_000;
  const at = (seconds: number) => START / 1000 + seconds;
  const limited = (reason: ApiErrorReason, seconds: number | null, code: ApiRequestError["code"] = "kiwoom_unavailable") =>
    new ApiRequestError(code, "서버 문장", { reason, retryAt: seconds === null ? null : at(seconds) });
  const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("계정 한도는 중립 문구를 보이고 retryAt에 지터를 더한 시각에 스스로 한 번 다시 적재한다", () => {
    const cell = mountCell(errored(limited("account_read_limit", 1)));
    expect(cell.seen.current?.error?.title).toBe("요청이 잠시 많아 곧 다시 불러옵니다");
    advance(900);
    expect(cell.reload).toHaveBeenCalledTimes(0);
    advance(1_200);
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });

  it("공용 조회 한도(rate_limited)도 한 번 다시 적재하고 그 문구는 공용 혼잡으로 남는다", () => {
    const cell = mountCell(errored(limited("rate_limited", 2)));
    expect(cell.seen.current?.error?.title).toBe("공용 조회가 몰렸습니다");
    advance(3_100);
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });

  it("다시 적재한 뒤 또 거절돼도 자동으로 더 부르지 않고, 곧 불러온다는 약속을 거둔다", () => {
    const cell = mountCell(errored(limited("account_read_limit", 1)));
    advance(2_100);
    cell.show(LOADING);
    cell.show(errored(limited("account_read_limit", 3)));
    expect(cell.seen.current?.error?.title).toBe("요청이 잠시 많아 불러오지 못했습니다");
    advance(10_000);
    expect(cell.reload).toHaveBeenCalledTimes(1);
  });

  it("성공해 봉이 나오면 다음 실패에서 다시 한 번 자동으로 적재한다", () => {
    const cell = mountCell(errored(limited("account_read_limit", 1)));
    advance(2_100);
    cell.show(LOADING);
    cell.show(ready());
    cell.show(ready(limited("account_read_limit", 4)));
    expect(cell.seen.current?.keptBars?.text).toContain("곧 다시 불러옵니다");
    advance(5_100);
    expect(cell.reload).toHaveBeenCalledTimes(2);
  });

  it("수동 다시 시도를 누르면 자동 재적재 몫이 다시 채워진다", () => {
    const cell = mountCell(errored(limited("account_read_limit", 1)));
    advance(2_100);
    cell.show(LOADING);
    cell.show(errored(limited("account_read_limit", 3)));
    act(() => cell.seen.current?.runCellAction("retry"));
    expect(cell.reload).toHaveBeenCalledTimes(2);
    cell.show(LOADING);
    cell.show(errored(limited("account_read_limit", 5)));
    advance(4_000);
    expect(cell.reload).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["retryAt이 없다", limited("account_read_limit", null)],
    ["retryAt이 1분보다 멀다", limited("account_read_limit", 120)],
    ["한도가 아닌 사유다", limited("kiwoom_error", 1)],
    ["사람이 고쳐야 한다", new ApiRequestError("kiwoom_auth_failed", "x", { reason: "account_read_limit", retryAt: at(1), manualActionRequired: true })],
    ["서버에 닿지 못했다", new ApiRequestError("network", "x")],
  ])("%s면 스스로 다시 적재하지 않는다", (_name, error) => {
    const cell = mountCell(errored(error));
    advance(130_000);
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it("점검 응답의 기다릴 시간 문구는 retryAt이 지나면 곧으로 바뀐다", () => {
    const cell = mountCell(errored(limited(UPSTREAM_MAINTENANCE, 3)));
    expect(cell.seen.current?.error?.detail).toBe("3초 뒤 다시 시도하세요");
    advance(3_100);
    expect(cell.seen.current?.error?.detail).toBe("곧 다시 시도하세요");
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });

  it("종목을 바꾸면 이전 종목의 대기 시각에 다시 적재하지 않는다", () => {
    const cell = mountCell(errored(limited("account_read_limit", 2)));
    cell.show(LOADING, "000660");
    advance(5_000);
    expect(cell.reload).toHaveBeenCalledTimes(0);
  });
});
