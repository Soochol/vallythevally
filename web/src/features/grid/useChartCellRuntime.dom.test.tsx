// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { StrictMode, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { ApiRequestError } from "../../api/http";
import type { CellStatus, ChartController } from "../../chart/ChartController";
import { DEFAULT_CHART_SETTINGS } from "../../chart/settings";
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
}: {
  status: CellStatus;
  reload: () => void;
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
    symbol: "005930",
    venue: "combined",
    period: "D",
    chartSettings: DEFAULT_CHART_SETTINGS,
    status,
    onOpenSearch: () => {},
  });
  return <section ref={sectionEl} />;
}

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
    const reload = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness status={{ kind: "loading" }} reload={reload} />
        </StrictMode>
      </QueryClientProvider>,
    );

    act(() => {
      useKiwoomLinkStore.setState({ status: CONNECTED });
    });
    view.rerender(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "error",
              error: new ApiRequestError("kiwoom_unavailable", "인증 차단", { reason: "auth_blocked", manualActionRequired: true }),
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );

    expect(reload).toHaveBeenCalledTimes(0);
  });

  it("연결 전 실패 상태였다가 connected가 되면 reload()를 한 번 호출한다", () => {
    const reload = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useKiwoomLinkStore.setState({ status: CONNECTING });
    render(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "error",
              error: new ApiRequestError("kiwoom_unavailable", "연결 전 실패", { reason: "kiwoom_unreachable" }),
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );

    act(() => {
      useKiwoomLinkStore.setState({ status: CONNECTED });
    });

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(["not_connected", "kiwoom_unreachable"] as const)(
    "연결 전에 시작한 로딩이 connected 직후 503(%s)으로 실패하면 reload()를 한 번 호출한다",
    (reason) => {
      const reload = vi.fn();
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      useKiwoomLinkStore.setState({ status: CONNECTING });
      const view = render(
        <QueryClientProvider client={client}>
          <StrictMode>
            <Harness status={{ kind: "loading" }} reload={reload} />
          </StrictMode>
        </QueryClientProvider>,
      );

      act(() => {
        useKiwoomLinkStore.setState({ status: CONNECTED });
      });
      expect(reload).toHaveBeenCalledTimes(0);

      view.rerender(
        <QueryClientProvider client={client}>
          <StrictMode>
            <Harness
              status={{
                kind: "error",
                error: new ApiRequestError("kiwoom_unavailable", "연결 중 실패", { reason }),
              }}
              reload={reload}
            />
          </StrictMode>
        </QueryClientProvider>,
      );

      expect(reload).toHaveBeenCalledTimes(1);
    },
  );

  it("연결 전 실패 뒤 loading으로 전환하면 재시도 플래그가 초기화되어 연결 후 영구 오류에서 reload()를 부르지 않는다", () => {
    const reload = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const view = render(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "error",
              error: new ApiRequestError("kiwoom_unavailable", "연결 전 실패", { reason: "kiwoom_unreachable" }),
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );

    view.rerender(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness status={{ kind: "loading" }} reload={reload} />
        </StrictMode>
      </QueryClientProvider>,
    );

    act(() => {
      useKiwoomLinkStore.setState({ status: CONNECTED });
    });

    view.rerender(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "error",
              error: new ApiRequestError("kiwoom_unavailable", "인증 차단", { reason: "auth_blocked", manualActionRequired: true }),
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );

    expect(reload).toHaveBeenCalledTimes(0);
  });

  it("연결 전 로딩 후 connected에서 auth_blocked(manualActionRequired=false)가 도착해도 reload()를 부르지 않는다", () => {
    const reload = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const view = render(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness status={{ kind: "loading" }} reload={reload} />
        </StrictMode>
      </QueryClientProvider>,
    );

    act(() => {
      useKiwoomLinkStore.setState({ status: CONNECTED });
    });
    view.rerender(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "error",
              error: new ApiRequestError("kiwoom_unavailable", "인증 차단", { reason: "auth_blocked" }),
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );

    expect(reload).toHaveBeenCalledTimes(0);
  });

  it("connected 이후 ready를 거친 뒤 발생한 오류(origin/main과 동일)에서는 reload()를 부르지 않는다", () => {
    const reload = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useKiwoomLinkStore.setState({ status: CONNECTING });
    const view = render(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness status={{ kind: "loading" }} reload={reload} />
        </StrictMode>
      </QueryClientProvider>,
    );

    act(() => {
      useKiwoomLinkStore.setState({ status: CONNECTED });
    });
    view.rerender(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "ready",
              latest: LATEST_BAR,
              prev: null,
              isCurrent: true,
              olderError: null,
              olderLoading: false,
              intradayEnd: false,
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );
    view.rerender(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "error",
              error: new ApiRequestError("kiwoom_unavailable", "연결 후 일시 오류", { reason: "kiwoom_unreachable" }),
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );

    expect(reload).toHaveBeenCalledTimes(0);
  });

  it("연결 전 refreshError가 있는 ready였다가 connected가 되면 reload()를 한 번 호출한다", () => {
    const reload = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useKiwoomLinkStore.setState({ status: CONNECTING });
    render(
      <QueryClientProvider client={client}>
        <StrictMode>
          <Harness
            status={{
              kind: "ready",
              latest: LATEST_BAR,
              prev: null,
              isCurrent: true,
              olderError: null,
              olderLoading: false,
              intradayEnd: false,
              refreshError: new ApiRequestError("kiwoom_unavailable", "갱신 실패", { reason: "kiwoom_unreachable" }),
            }}
            reload={reload}
          />
        </StrictMode>
      </QueryClientProvider>,
    );

    act(() => {
      useKiwoomLinkStore.setState({ status: CONNECTED });
    });

    expect(reload).toHaveBeenCalledTimes(1);
  });
});
