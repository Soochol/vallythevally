// @vitest-environment happy-dom
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeCallAuction } from "../../stores/expectedHistory";
import type { LadderRow } from "../market-window/ladder";
import { ExpectedChart, ExpectedInlineSpark } from "./ExpectedChart";
import { ExpectedHistoryPanel } from "./ExpectedHistoryPanel";
import { ExpectedMiniPanelAnchor } from "./ExpectedPanelView";
import { type ActiveExpectedSession, type ActiveViSession, partialCoverageLabel, resolveActiveExpectedSession } from "./model";
import { useEmptyRowDock } from "./useEmptyRowDock";
import { ENDED_HOLD_SEC, useExpectedSessionLatch } from "./useExpectedSessionLatch";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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

  it("도킹 패널은 showTrapInPanel이 켜지면 VI 함정 경보를 role alert로 표시한다", () => {
    const session: ActiveViSession = {
      ...sampleViSession(),
      elapsedSec: 112,
      remainingSec: 8,
      trapAlert: { reason: "price_drop", changePct: -1.2, detectedAt: 100 },
    };
    render(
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
        showTrapInPanel
        onClose={vi.fn()}
      />,
    );
    const trap = screen.getByTestId("order-vi-trap");
    expect(trap.getAttribute("role")).toBe("alert");
    expect(trap.textContent).toBe("막판급락");
  });

  it("종료 미니 카드는 실제 체결가와 예상 대비 차이, 체결가 마커를 표시한다", () => {
    const session = sampleViSession();
    const { container } = render(
      <ExpectedHistoryPanel
        mode="mini"
        session={session}
        previousClose={70_000}
        ended
        outcomePrice={100_500}
        onClose={vi.fn()}
      />,
    );
    const card = screen.getByTestId("order-expected-popover");
    expect(card.hasAttribute("data-ended")).toBe(true);
    expect(card.textContent).toContain("종료");
    expect(card.textContent).toContain("해제가");
    expect(card.textContent).toContain("100,500");
    expect(card.textContent).toContain("예상 대비 +500");
    expect(container.querySelector("circle.xh-outcome-dot")).not.toBeNull();
  });

  it("도킹 패널은 세션 시작보다 늦게 수집된 부분 이력의 시작 시각을 표시한다", () => {
    const base = sampleViSession();
    const lateStart = (base.startedAt ?? 0) + 45;
    const session: ActiveViSession = {
      ...base,
      expectedSeries: [{ t: lateStart, price: 77_200, qty: 400 }],
      coverageFrom: lateStart,
    };
    render(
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
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("expected-coverage").textContent).toBe("◔ 10:00:45부터");
  });

  it("축약 도킹(3-4행)과 미니 카드에서도 부분 이력 시작 시각을 표시하고 combined 08:50 정상 시작에는 거짓 경고를 띄우지 않는다", () => {
    const base = sampleViSession();
    const lateStart = (base.startedAt ?? 0) + 45;
    const partialSession: ActiveViSession = {
      ...base,
      expectedSeries: [{ t: lateStart, price: 77_200, qty: 400 }],
      coverageFrom: lateStart,
    };
    const { rerender } = render(
      <ExpectedHistoryPanel
        mode="docked"
        session={partialSession}
        previousClose={70_000}
        dock={{
          position: "top",
          startRow: 0,
          rowCount: 3,
          topPx: 4,
          heightPx: 72,
          widthPx: 260,
          showDetails: false,
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("expected-coverage").textContent).toBe("◔ 10:00:45부터");

    rerender(
      <ExpectedHistoryPanel
        mode="mini"
        session={partialSession}
        previousClose={70_000}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("expected-coverage").textContent).toBe("◔ 10:00:45부터");

    const t085002 = Math.floor(Date.parse("2026-11-18T08:50:02+09:00") / 1000);
    const auction = activeCallAuction(t085002, "combined", true)!;
    const resolved = resolveActiveExpectedSession(
      { kind: "inactive", reason: "cleared" },
      {
        kind: "active",
        sessionKey: "005930:1:opening",
        auction,
        remainingSec: 598,
        expectedSeries: [{ t: t085002, price: 70_500, qty: 200 }],
        coverageFrom: t085002,
      },
    )!;
    expect(partialCoverageLabel(resolved)).toBeNull();
  });

  it("미니 카드는 스크롤 바깥 sticky 앵커(xh-mini-anchor) 안에 렌더링된다", () => {
    const session = sampleViSession();
    const { container } = render(
      <ExpectedMiniPanelAnchor
        view={{ kind: "mini", session }}
        previousClose={70_000}
        inset="order"
        onClose={vi.fn()}
      />,
    );
    const anchor = container.querySelector(".xh-mini-anchor");
    expect(anchor?.getAttribute("data-inset")).toBe("order");
    expect(screen.getByTestId("order-expected-popover").closest(".xh-mini-anchor")).toBe(anchor);
  });
});

function DockHarness({ rows, scrollTop, viewportHeight }: {
  readonly rows: readonly LadderRow[];
  readonly scrollTop: number;
  readonly viewportHeight: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dock = useEmptyRowDock({
    containerRef: ref,
    rows,
    rowHeightPx: 24,
    enabled: true,
  });
  return (
    <div
      ref={(node) => {
        ref.current = node;
        if (node) {
          Object.defineProperty(node, "clientHeight", { configurable: true, value: viewportHeight });
          Object.defineProperty(node, "clientWidth", { configurable: true, value: 360 });
          Object.defineProperty(node, "scrollTop", { configurable: true, value: scrollTop });
        }
      }}
    >
      <div className="mw-ladder">
        <div
          className="mw-lr"
          ref={(row) => {
            if (row) {
              row.getBoundingClientRect = () => ({
                x: 0, y: 0, width: 360, height: 44, top: 0, right: 360, bottom: 44, left: 0, toJSON: () => ({}),
              });
            }
          }}
        />
      </div>
      <span data-testid="dock-out">{dock ? `${dock.position}:${dock.topPx}:${dock.heightPx}` : "none"}</span>
    </div>
  );
}

describe("useEmptyRowDock 모바일 행 높이 측정", () => {
  it("렌더된 행 높이가 44px이면 데스크톱 24px 대신 44px로 계산해 가격 행을 덮지 않는다", () => {
    const rows: LadderRow[] = Array.from({ length: 20 }, (_, i) => ({
      key: `r${i}`,
      price: i >= 7 && i <= 12 ? 70_000 - (i - 7) * 100 : null,
      ask: null,
      bid: null,
      askRatio: 0,
      bidRatio: 0,
      current: i === 10,
      repeat: false,
      rate: null,
    }));
    render(<DockHarness rows={rows} scrollTop={280} viewportHeight={320} />);
    expect(screen.getByTestId("dock-out").textContent).toBe("none");
  });
});

function LatchHarness({
  session,
  scopeKey,
  enabled,
  lastPrice,
  suppressViEnd = false,
}: {
  readonly session: ActiveExpectedSession | null;
  readonly scopeKey: string;
  readonly enabled: boolean;
  readonly lastPrice: number | null;
  readonly suppressViEnd?: boolean;
}) {
  const { state, foldToChip } = useExpectedSessionLatch({
    activeSession: session,
    scopeKey,
    enabled,
    lastPrice,
    previousClose: 70_000,
    suppressViEnd,
  });
  return (
    <div>
      <span data-testid="phase">{state.phase}</span>
      <span data-testid="outcome">
        {state.phase === "ended_hold" || state.phase === "ended_chip" ? (state.ended.outcomePrice ?? "none") : "none"}
      </span>
      <button type="button" data-testid="fold" onClick={foldToChip}>fold</button>
    </div>
  );
}

describe("useExpectedSessionLatch", () => {
  it("세션 종료 시 60초 동안 ended_hold를 유지하고 체결가를 갱신한 뒤 ended_chip으로 접는다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const session = sampleViSession();

    const view = render(<LatchHarness session={session} scopeKey="005930:krx" enabled lastPrice={70_000} />);
    expect(screen.getByTestId("phase").textContent).toBe("active");

    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={70_000} />);
    expect(screen.getByTestId("phase").textContent).toBe("ended_hold");
    expect(screen.getByTestId("outcome").textContent).toBe("70000");

    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={77_400} />);
    expect(screen.getByTestId("outcome").textContent).toBe("77400");

    act(() => {
      vi.advanceTimersByTime(ENDED_HOLD_SEC * 1000);
    });
    expect(screen.getByTestId("phase").textContent).toBe("ended_chip");

    view.rerender(<LatchHarness session={null} scopeKey="000660:krx" enabled lastPrice={200_000} />);
    expect(screen.getByTestId("phase").textContent).toBe("idle");
  });

  it("수동 접기는 즉시 ended_chip으로 전환하고 종목·거래소 전환이나 비활성화 때는 종료 상태를 만들지 않는다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const session = sampleViSession();

    const view = render(<LatchHarness session={session} scopeKey="005930:krx" enabled lastPrice={70_000} />);
    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled={false} lastPrice={70_000} />);
    expect(screen.getByTestId("phase").textContent).toBe("idle");

    view.rerender(<LatchHarness session={session} scopeKey="005930:krx" enabled lastPrice={70_000} />);
    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={71_000} />);
    expect(screen.getByTestId("phase").textContent).toBe("ended_hold");

    fireEvent.click(screen.getByTestId("fold"));
    expect(screen.getByTestId("phase").textContent).toBe("ended_chip");
  });

  it("vi_reset(suppressViEnd)에는 가짜 종료 배너를 띄우지 않고, 정상 종료 후 첫 체결가를 고정하며 타이머를 매초 재생성하지 않는다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const session = sampleViSession();

    const view = render(<LatchHarness session={session} scopeKey="005930:krx" enabled lastPrice={70_000} />);
    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={70_000} suppressViEnd />);
    expect(screen.getByTestId("phase").textContent).toBe("idle");

    view.rerender(<LatchHarness session={session} scopeKey="005930:krx" enabled lastPrice={70_000} />);
    intervalSpy.mockClear();
    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={70_000} />);
    expect(screen.getByTestId("phase").textContent).toBe("ended_hold");
    expect(intervalSpy).toHaveBeenCalledTimes(1);

    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={77_400} />);
    expect(screen.getByTestId("outcome").textContent).toBe("77400");

    view.rerender(<LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={79_900} />);
    expect(screen.getByTestId("outcome").textContent).toBe("77400");

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(intervalSpy).toHaveBeenCalledTimes(1);
    intervalSpy.mockRestore();
  });
});
