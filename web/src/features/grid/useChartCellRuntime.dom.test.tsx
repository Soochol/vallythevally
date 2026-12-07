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
});
