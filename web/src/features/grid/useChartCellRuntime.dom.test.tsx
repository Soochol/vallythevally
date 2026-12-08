// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { StrictMode, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiErrorReason } from "../../api/generated/ApiErrorReason";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { ApiRequestError } from "../../api/http";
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

function Harness({
  status,
  reload,
  symbol,
}: {
  status: CellStatus;
  reload: () => void;
  symbol: string;
}) {
  const sectionEl = useRef<HTMLElement>(null);
  const ctl = useRef<ChartController | null>({
    reload,
    setFinancials: () => {},
    setViTimes: () => {},
    setTheme: () => {},
    setTickReplay: () => {},
    subscribePointedBar: () => () => {},
  } as unknown as ChartController);
  useChartCellRuntime({
    cellId: windowId("cell-1"),
    ctl,
    sectionEl,
    symbol,
    venue: "combined",
    period: "D",
    chartSettings: SAVED_CHART_BASE_SETTINGS,
    status,
    onOpenSearch: () => {},
  });
  return <section ref={sectionEl} />;
}

function mountCell(initial: CellStatus) {
  const reload = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (status: CellStatus, symbol: string) => (
    <QueryClientProvider client={client}>
      <StrictMode>
        <Harness status={status} reload={reload} symbol={symbol} />
      </StrictMode>
    </QueryClientProvider>
  );
  const view = render(tree(initial, "005930"));
  return { reload, show: (status: CellStatus, symbol = "005930") => view.rerender(tree(status, symbol)) };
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
  intradayEnd: false,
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
