// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExpectedChart, ExpectedInlineSpark } from "./ExpectedChart";
import { ExpectedHistoryPanel } from "./ExpectedHistoryPanel";
import type { ActiveViSession } from "./model";

afterEach(cleanup);

function sampleViSession(): ActiveViSession {
  const start = Math.floor(Date.parse("2026-11-18T10:00:00+09:00") / 1000);
  return {
    kind: "vi",
    sessionKey: "vi:005930:krx:up:1",
    market: "krx",
    direction: "up",
    tone: "up",
    badgeFull: "상승 VI",
    badgeMarket: "KRX",
    badgeShort: "VI▲",
    fullLabel: "상승 VI · KRX",
    triggerPrice: 77_000,
    startedAt: start,
    elapsedSec: 60,
    remainingSec: 60,
    durationSec: 120,
    expectedSeries: [
      { t: start + 10, price: 20_000, qty: 1_000 },
      { t: start + 30, price: 100_000, qty: 500 },
    ],
    trapAlert: null,
    outcomeLabel: "해제가",
  };
}

describe("ExpectedChart 및 ExpectedHistoryPanel", () => {
  it("차트와 스파크라인 막대 높이는 대금이 아니라 예상체결량(주)에 비례한다", () => {
    const session = sampleViSession();
    const { container } = render(
      <>
        <ExpectedChart
          session={session}
          previousClose={70_000}
          widthPx={300}
          heightPx={120}
          showAxis
          testId="chart-svg"
        />
        <ExpectedInlineSpark
          series={session.expectedSeries}
          direction="up"
          width={72}
          height={18}
          className="od-vi-spark"
          testId="spark-svg"
        />
      </>,
    );

    const chartBars = [...container.querySelectorAll('[data-testid="chart-svg"] rect.od-vi-spark-bar')];
    expect(chartBars).toHaveLength(2);
    const chartH0 = Number(chartBars[0]!.getAttribute("height"));
    const chartH1 = Number(chartBars[1]!.getAttribute("height"));
    expect(chartH0).toBeGreaterThan(chartH1);
    expect(chartH0 / chartH1).toBeCloseTo(2, 1);

    const sparkBars = [...container.querySelectorAll('[data-testid="spark-svg"] rect.od-vi-spark-bar')];
    expect(sparkBars).toHaveLength(2);
    const sparkH0 = Number(sparkBars[0]!.getAttribute("height"));
    const sparkH1 = Number(sparkBars[1]!.getAttribute("height"));
    expect(sparkH0).toBeGreaterThan(sparkH1);
    expect(sparkH0 / sparkH1).toBeCloseTo(2, 1);
  });

  it("도킹 패널은 region 역할과 aria-live off를 가지며 바깥 클릭을 가로채지 않는다", () => {
    const onClose = vi.fn();
    const onOutsideClick = vi.fn();
    const session = sampleViSession();
    render(
      <div>
        <button type="button" onClick={onOutsideClick}>주문 칸</button>
        <ExpectedHistoryPanel
          mode="docked"
          session={session}
          previousClose={70_000}
          dock={{
            position: "top",
            startRow: 0,
            rowCount: 7,
            topPx: 4,
            heightPx: 168,
            widthPx: 320,
            showDetails: true,
          }}
          sparkTestId="order-vi-sparkline"
          onClose={onClose}
        />
      </div>,
    );

    const panel = screen.getByRole("region", { name: "예상체결 추이" });
    expect(panel.getAttribute("aria-live")).toBe("off");
    expect(panel.getAttribute("data-mode")).toBe("docked");

    fireEvent.click(screen.getByRole("button", { name: "주문 칸" }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("expected-panel-collapse"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("비모달 미니 카드도 바깥 클릭을 소비하지 않고 Esc로 닫힌다", () => {
    const onClose = vi.fn();
    const onOutsideClick = vi.fn();
    const session = sampleViSession();
    render(
      <div>
        <button type="button" onClick={onOutsideClick}>주문 칸</button>
        <ExpectedHistoryPanel
          mode="mini"
          session={session}
          previousClose={70_000}
          onClose={onClose}
        />
      </div>,
    );

    expect(screen.getByTestId("order-expected-popover").getAttribute("data-mode")).toBe("mini");
    fireEvent.click(screen.getByRole("button", { name: "주문 칸" }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
