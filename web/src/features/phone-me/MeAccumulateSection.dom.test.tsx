// @vitest-environment happy-dom
import { screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import * as gatewayStart from "../../gateway/start";
import * as accumulateSession from "../../session/accumulate";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { MeAccumulateSection } from "./MeAccumulateSection";

resetDomAfterEach();

afterEach(() => {
  vi.restoreAllMocks();
});

function connectGateway() {
  vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({} as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
}

const STORED_RULE: accumulateSession.StoredRule = {
  version: 1,
  signed: {
    rule: {
      id: "rule-1",
      target: { broker: "kiwoom", account: "12345678" },
      symbol: "005930",
      basis: { kind: "amount", won: 100_000 },
      cycle: { kind: "weekly", weekdays: 0b00101 },
      atMinute: 600,
      orderKind: "market",
      priceCapWon: null,
      expiresAtMs: 1_800_000_000_000,
    },
  },
} as unknown as accumulateSession.StoredRule;

test("M5: 직결 모으기 규칙이 있으면 규칙 요약을 보인다", async () => {
  connectGateway();
  vi.spyOn(accumulateSession, "fetchRules").mockResolvedValue([STORED_RULE]);

  renderWithProviders(<MeAccumulateSection active onOpenAccumulatePage={() => {}} />);

  await waitFor(() => {
    expect(screen.getByText("005930")).toBeTruthy();
  });
  expect(screen.getByText("100,000원")).toBeTruthy();
  expect(screen.getByText("매주 월·수 10:00")).toBeTruthy();
  expect(screen.queryByText("등록된 모으기 규칙이 없습니다")).toBeNull();
});

test("M5: 규칙이 정말 없으면 없다고 보인다", async () => {
  connectGateway();
  vi.spyOn(accumulateSession, "fetchRules").mockResolvedValue([]);

  renderWithProviders(<MeAccumulateSection active onOpenAccumulatePage={() => {}} />);

  await waitFor(() => {
    expect(screen.getByText("등록된 모으기 규칙이 없습니다")).toBeTruthy();
  });
});

test("M5: 읽을 수 없으면 없다고 하지 않고 중립 문구를 보인다", async () => {
  connectGateway();
  vi.spyOn(accumulateSession, "fetchRules").mockRejectedValue(new Error("down"));

  renderWithProviders(<MeAccumulateSection active onOpenAccumulatePage={() => {}} />);

  await waitFor(() => {
    expect(screen.getByText("모으기 규칙을 지금 읽을 수 없습니다")).toBeTruthy();
  });
  expect(screen.queryByText("등록된 모으기 규칙이 없습니다")).toBeNull();
});

test("M5: 게이트웨이가 없으면 없다고 하지 않고 중립 문구를 보인다", () => {
  vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue(null);
  const fetchRules = vi.spyOn(accumulateSession, "fetchRules");

  renderWithProviders(<MeAccumulateSection active onOpenAccumulatePage={() => {}} />);

  expect(screen.getByText("모으기 규칙을 지금 읽을 수 없습니다")).toBeTruthy();
  expect(fetchRules).not.toHaveBeenCalled();
});
