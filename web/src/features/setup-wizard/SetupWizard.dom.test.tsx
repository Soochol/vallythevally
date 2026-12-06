// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { SetupWizard } from "./SetupWizard";

const BASE_LINK: KiwoomLinkStatus = {
  environment: "real",
  keySource: "file",
  appKeyTail: "7Z2D",
  credentialId: "k1",
  state: "disconnected",
  problem: null,
  message: "연결 안 됨",
  retryAt: null,
  needsAcknowledgement: false,
  step: null,
  tokenExpiresAt: null,
  realtimeRegistered: null,
  symbolCount: null,
  registeredIp: null,
  atStart: null,
};

const NO_KEY: KiwoomLinkStatus = {
  ...BASE_LINK,
  keySource: "none",
  appKeyTail: null,
  credentialId: null,
  state: "noKey",
};

beforeEach(() => {
  sessionStorage.clear();
  useKiwoomLinkStore.setState({ status: null, kiwoom: null, source: null, pushes: 0, sourcePushes: 0, sourceRevision: 0 });
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "acct-local-1",
      signedInAt: 1_762_650_000,
      sync: { state: "running", lastSuccessAt: 1_762_650_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
});

resetDomAfterEach();

test("s.kiwoom이 null이고 s.status가 KIS 스냅샷이면 로딩 화면을 유지하다가 kiwoom NO_KEY 도착 뒤 1단계로 연다", async () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom") return { body: NO_KEY };
    if (pathname === "/api/system/orders") return { body: { accounts: [], activeKeyId: null } };
    if (pathname === "/api/system/settings") return { body: { kiwoomTarget: { kind: "kiwoom", host: "api.kiwoom.com" } } };
    return { body: {} };
  });

  useKiwoomLinkStore.setState({
    kiwoom: null,
    status: { ...BASE_LINK, state: "connected", message: "한투에 연결되어 있습니다" },
  });

  const { client } = renderWithProviders(<SetupWizard />);
  expect(screen.getByText("연결 상태를 불러오는 중입니다")).toBeTruthy();

  await waitFor(() => expect(screen.getByRole("heading", { name: "증권사 포털에서 키를 받고 IP를 등록합니다" })).toBeTruthy());
  client.clear();
});

test("로컬 8050 뒤 issueIntervalWait(needsAcknowledgement=true)는 8050 확인 두 칸을 보이고 acknowledged=true로 연결한다", async () => {
  const waitAfter8050: KiwoomLinkStatus = {
    ...BASE_LINK,
    state: "failed",
    problem: "issueIntervalWait",
    needsAcknowledgement: true,
    retryAt: null,
    message: "8050 뒤 발급 간격 대기",
  };
  const api = stubFetch(({ pathname, method }) => {
    if (pathname === "/api/system/kiwoom") return { body: waitAfter8050 };
    if (pathname === "/api/system/kiwoom/ip-check") return { body: { ip: "198.51.100.8", checkedAt: 1_762_650_100 } };
    if (pathname === "/api/system/kiwoom/connect" && method === "POST") return { body: { ...BASE_LINK, state: "connected" } };
    if (pathname === "/api/system/orders") return { body: { accounts: [], activeKeyId: null } };
    return { body: {} };
  });

  useKiwoomLinkStore.setState({ kiwoom: waitAfter8050, status: waitAfter8050 });
  const { client } = renderWithProviders(<SetupWizard />);

  expect(screen.getByRole("heading", { name: "증권사가 이 IP를 거절했습니다 (8050)" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "내 공인 IP 확인" }));
  expect(await screen.findByText("198.51.100.8")).toBeTruthy();

  const retry = screen.getByRole("button", { name: "다시 연결" }) as HTMLButtonElement;
  expect(retry.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
  fireEvent.click(screen.getByLabelText("반복 발급 잠금이 풀렸는지 확인했습니다"));
  expect(retry.disabled).toBe(false);
  fireEvent.click(retry);

  await waitFor(() => expect(api.callsTo("POST", "/api/system/kiwoom/connect")).toHaveLength(1));
  expect(api.callsTo("POST", "/api/system/kiwoom/connect")[0]!.json()).toEqual({ acknowledged: true });
  client.clear();
});

test("로컬 마법사 1단계는 registeredIp가 있어도 체크를 해제할 수 있고, 2단계 KiwoomKeyForm은 이름표 떼기 경고를 보인다", async () => {
  const noKeyWithRegIp: KiwoomLinkStatus = { ...NO_KEY, registeredIp: { ip: "203.0.113.7", at: 1_762_650_000 } };
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom") return { body: noKeyWithRegIp };
    if (pathname === "/api/system/orders") return { body: { accounts: [], activeKeyId: null } };
    if (pathname === "/api/system/settings") return { body: { kiwoomTarget: { kind: "kiwoom", host: "api.kiwoom.com" } } };
    return { body: {} };
  });

  useKiwoomLinkStore.setState({ kiwoom: noKeyWithRegIp, status: noKeyWithRegIp });
  const { client } = renderWithProviders(<SetupWizard />);

  expect(screen.getByRole("heading", { name: "앱키와 시크릿을 붙여넣습니다" })).toBeTruthy();
  const appKeyInput = screen.getByLabelText("앱키") as HTMLInputElement;
  fireEvent.change(appKeyInput, { target: { value: "appkey: FAKEAPPKEY12345678" } });
  expect(screen.getByText("이름표(appkey: 등)가 함께 붙었습니다. 값만 남기세요")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "이름표 떼기" }));
  expect(appKeyInput.value).toBe("FAKEAPPKEY12345678");

  fireEvent.click(screen.getByRole("button", { name: "이전" }));
  const ipCheckbox = screen.getByLabelText("포털에 지금 공인 IP를 등록했습니다") as HTMLInputElement;
  expect(ipCheckbox.checked).toBe(true);
  fireEvent.click(ipCheckbox);
  expect(ipCheckbox.checked).toBe(false);
  expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(true);
  client.clear();
});

test("pathStopped 실패는 서버 재시작이 필요하므로 다시 시도 버튼을 보이지 않는다", () => {
  const stopped: KiwoomLinkStatus = { ...BASE_LINK, state: "failed", problem: "pathStopped", message: "연결 경로가 멈췄습니다" };
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom") return { body: stopped };
    if (pathname === "/api/system/orders") return { body: { accounts: [], activeKeyId: null } };
    return { body: {} };
  });

  useKiwoomLinkStore.setState({ kiwoom: stopped, status: stopped });
  const { client } = renderWithProviders(<SetupWizard />);

  expect(screen.getByRole("heading", { name: "연결하지 못했습니다" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  client.clear();
});
