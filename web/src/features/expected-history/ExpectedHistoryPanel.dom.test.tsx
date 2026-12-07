// @vitest-environment happy-dom
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeCallAuction } from "../../stores/expectedHistory";
import { expectedHistoryStore } from "../../stores/realtime";
import { useViSession } from "../../stores/viSession";
import { applyDensity } from "../../persist/density";
import { resetDensityCssCache } from "../../styles/cssDensity";
import { installDomShims } from "../../test/domSetup";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ViState } from "../../api/generated/ViState";
import { DialogFrame } from "../dialog/DialogParts";
import type { LadderRow } from "../market-window/ladder";
import { resolveLadderMarket } from "../market-window/ladderMarket";
import { ExpectedHeaderBar } from "../order/ExpectedHeaderBar";
import { ExpectedChart, ExpectedInlineSpark } from "./ExpectedChart";
import { ExpectedHistoryPanel } from "./ExpectedHistoryPanel";
import { ExpectedMiniPanelAnchor } from "./ExpectedPanelView";
import {
  type ActiveAuctionSession,
  type ActiveExpectedSession,
  type ActiveViSession,
  partialCoverageLabel,
  resolveActiveExpectedSession,
} from "./model";
import { useEmptyRowDock } from "./useEmptyRowDock";
import { ENDED_HOLD_SEC, useExpectedSessionLatch, type ViReleaseMatch } from "./useExpectedSessionLatch";

beforeEach(() => {
  installDomShims();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

  it("빈 예상체결 차트는 진행 중이면 대기 문구를, 종료 후에는 이 날은 자료가 없습니다를 보인다", () => {
    const emptySession = { ...sampleViSession(), expectedSeries: [] };
    const { rerender } = render(
      <ExpectedChart
        session={emptySession}
        previousClose={70_000}
        widthPx={248}
        heightPx={56}
        showAxis={false}
        ended={false}
        testId="empty-chart"
      />,
    );
    expect(screen.getByTestId("empty-chart").textContent).toBe("대기 · 첫 예상체결을 기다리는 중");

    rerender(
      <ExpectedChart
        session={emptySession}
        previousClose={70_000}
        widthPx={248}
        heightPx={56}
        showAxis={false}
        ended
        testId="empty-chart"
      />,
    );
    expect(screen.getByTestId("empty-chart").textContent).toBe("이 날은 자료가 없습니다");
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
            leftPx: 0,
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
          leftPx: 0,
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
          leftPx: 0,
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
          leftPx: 0,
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
        endAt: Math.floor(Date.parse("2026-11-18T09:00:00+09:00") / 1000),
        expectedSeries: [{ t: t085002, price: 70_500, qty: 200 }],
        coverageFrom: t085002,
      },
    )!;
    expect(partialCoverageLabel(resolved)).toBeNull();
  });

  it("미니 카드는 부분 이력 라벨과 발동가를 보조 행에 배치하고 닫기 버튼을 헤더 우측에 고정한다", () => {
    const base = sampleViSession();
    const lateStart = (base.startedAt ?? 0) + 45;
    const partialSession: ActiveViSession = {
      ...base,
      expectedSeries: [{ t: lateStart, price: 77_200, qty: 400 }],
      coverageFrom: lateStart,
    };
    const { container } = render(
      <ExpectedHistoryPanel
        mode="mini"
        session={partialSession}
        previousClose={70_000}
        onClose={vi.fn()}
      />,
    );
    const top = container.querySelector(".xh-panel-top")!;
    const lead = top.querySelector(".xh-panel-lead");
    const closeBtn = screen.getByTestId("expected-mini-close");
    const sub = container.querySelector(".xh-panel-sub")!;
    expect(lead).not.toBeNull();
    expect(closeBtn.parentElement).toBe(top);
    expect(top.querySelector('[data-testid="expected-coverage"]')).toBeNull();
    expect(sub.querySelector('[data-testid="expected-coverage"]')?.textContent).toBe("◔ 10:00:45부터");
    expect(sub.textContent).toContain("발동 77,000");
  });

  it("DialogFrame 안에서 panelControl 없이 연 미니 카드는 Top-Layer Popover로 열리고 Escape 시 다이얼로그를 닫지 않는다", () => {
    const onDialogClose = vi.fn();
    const start = Math.floor(Date.parse("2026-11-18T10:00:00+09:00") / 1000);
    render(
      <DialogFrame labelledBy="phone-book-title" width="w-[360px]" onClose={onDialogClose}>
        <h2 id="phone-book-title">삼성전자 호가</h2>
        <ExpectedHeaderBar
          variant="book"
          viState={{
            kind: "active",
            sessionKey: "005930:krx:up:1",
            trigger: {
              symbol: "005930",
              market: "krx",
              active: true,
              direction: "up",
              triggerPrice: 77_000,
              base: 70_000,
              triggeredAt: start,
              releasedAt: null,
            },
            elapsedSec: 20,
            remainingSec: 100,
            expectedSeries: [{ t: start + 5, price: 77_200, qty: 300 }],
            trapAlert: null,
            coverageFrom: start + 5,
          }}
          auctionState={{ kind: "inactive" }}
          previousClose={70_000}
        />
      </DialogFrame>,
    );

    const trigger = screen.getByTestId("order-vi-top").querySelector("button.od-xhead-main")!;
    fireEvent.click(trigger);

    const card = screen.getByTestId("order-expected-popover");
    const popoverHost = card.closest('[popover="manual"]');
    expect(popoverHost).not.toBeNull();
    expect(popoverHost?.classList.contains("xh-standalone-anchor")).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("order-expected-popover")).toBeNull();
    expect(onDialogClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onDialogClose).toHaveBeenCalledTimes(1);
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

  it("도킹 패널은 현재 밀도의 머리·꼬리·테두리 높이를 뺀 viewBox 높이로 차트를 그린다", () => {
    resetDensityCssCache();
    applyDensity("compact");
    try {
      const session = sampleViSession();
      const dock = {
        position: "top" as const,
        startRow: 0,
        rowCount: 7,
        topPx: 4,
        leftPx: 0,
        heightPx: 168,
        widthPx: 320,
        showDetails: true,
      };
      const { rerender } = render(
        <ExpectedHistoryPanel
          mode="docked"
          session={session}
          previousClose={70_000}
          dock={dock}
          sparkTestId="dock-chart-svg"
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByTestId("dock-chart-svg").getAttribute("viewBox")).toBe("0 0 320 123");

      act(() => {
        applyDensity("max");
      });
      rerender(
        <ExpectedHistoryPanel
          mode="docked"
          session={session}
          previousClose={70_000}
          dock={dock}
          sparkTestId="dock-chart-svg"
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByTestId("dock-chart-svg").getAttribute("viewBox")).toBe("0 0 320 109");

      const minDock = {
        position: "top" as const,
        startRow: 0,
        rowCount: 3,
        topPx: 4,
        leftPx: 0,
        heightPx: 60,
        widthPx: 320,
        showDetails: false,
      };
      rerender(
        <ExpectedHistoryPanel
          mode="docked"
          session={session}
          previousClose={70_000}
          dock={minDock}
          sparkTestId="dock-chart-svg"
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByTestId("dock-chart-svg").getAttribute("viewBox")).toBe("0 0 320 27");

      act(() => {
        applyDensity("compact");
      });
      rerender(
        <ExpectedHistoryPanel
          mode="docked"
          session={session}
          previousClose={70_000}
          dock={minDock}
          sparkTestId="dock-chart-svg"
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByTestId("dock-chart-svg").getAttribute("viewBox")).toBe("0 0 320 33");
    } finally {
      applyDensity("compact");
      resetDensityCssCache();
    }
  });

  it("mini 모드는 밀도 CSS 조회를 수행하지 않고 도킹 모드는 실제 .xh-panel-body 높이를 우선 사용한다", () => {
    resetDensityCssCache();
    const session = sampleViSession();
    const spy = vi.spyOn(window, "getComputedStyle");
    try {
      render(
        <ExpectedHistoryPanel
          mode="mini"
          session={session}
          previousClose={70_000}
          onClose={vi.fn()}
        />,
      );
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      resetDensityCssCache();
    }

    let triggerResize: (() => void) | null = null;
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class ManualResizeObserver {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        triggerResize = () => this.cb([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", ManualResizeObserver);
    try {
      const { container } = render(
        <ExpectedHistoryPanel
          mode="docked"
          session={session}
          previousClose={70_000}
          dock={{
            position: "top",
            startRow: 0,
            rowCount: 3,
            topPx: 4,
            leftPx: 0,
            heightPx: 60,
            widthPx: 260,
            showDetails: false,
          }}
          sparkTestId="measured-dock-svg"
          onClose={vi.fn()}
        />,
      );
      const body = container.querySelector<HTMLElement>(".xh-panel-body")!;
      Object.defineProperty(body, "clientWidth", { configurable: true, value: 260 });
      Object.defineProperty(body, "clientHeight", { configurable: true, value: 25 });
      act(() => {
        triggerResize?.();
      });
      expect(screen.getByTestId("measured-dock-svg").getAttribute("viewBox")).toBe("0 0 260 25");
    } finally {
      vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
    }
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

  it("스크롤 이벤트에서는 캐시한 레이아웃 지표를 재사용하고 getComputedStyle을 다시 부르지 않는다", () => {
    const rows: LadderRow[] = Array.from({ length: 20 }, (_, i) => ({
      key: `r${i}`,
      price: i >= 10 && i <= 15 ? 70_000 - (i - 10) * 100 : null,
      ask: null,
      bid: null,
      askRatio: 0,
      bidRatio: 0,
      current: i === 12,
      repeat: false,
      rate: null,
    }));
    const spy = vi.spyOn(window, "getComputedStyle");
    const { container } = render(<DockHarness rows={rows} scrollTop={0} viewportHeight={440} />);
    const scrollBox = container.firstElementChild as HTMLElement;
    spy.mockClear();

    fireEvent.scroll(scrollBox);
    fireEvent.scroll(scrollBox);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("호가 틱으로 rows 참조가 바뀌어도 ResizeObserver를 재생성하거나 getComputedStyle을 다시 부르지 않고 data-rate-hidden 변화에는 topSpan을 재측정한다", async () => {
    let createdObservers = 0;
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class CountingResizeObserver {
      constructor(_cb: ResizeObserverCallback) {
        createdObservers += 1;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", CountingResizeObserver);

    let infoVisible = false;
    function BookDockHarness({ rows, rateHidden }: { readonly rows: readonly LadderRow[]; readonly rateHidden: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      const dock = useEmptyRowDock({ containerRef: ref, rows, rowHeightPx: 24, enabled: true });
      return (
        <div className="bk" data-rate-hidden={rateHidden ? "" : undefined}>
          <div
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, "clientHeight", { configurable: true, value: 440 });
                Object.defineProperty(node, "clientWidth", { configurable: true, value: 310 });
                Object.defineProperty(node, "scrollTop", { configurable: true, value: 0 });
              }
            }}
          >
            <div
              className="mw-ladder"
              ref={(ladder) => {
                if (ladder) {
                  Object.defineProperty(ladder, "clientWidth", { configurable: true, value: 310 });
                  ladder.getBoundingClientRect = () => ({
                    x: 0, y: 0, width: 310, height: 440, top: 0, right: 310, bottom: 440, left: 0, toJSON: () => ({}),
                  });
                }
              }}
            >
              <div
                className="mw-lr"
                ref={(row) => {
                  if (row) {
                    row.getBoundingClientRect = () => ({
                      x: 0, y: 0, width: 310, height: 24, top: 0, right: 310, bottom: 24, left: 0, toJSON: () => ({}),
                    });
                  }
                }}
              />
              <div
                className="mw-info-cell"
                ref={(info) => {
                  if (info) {
                    info.getBoundingClientRect = () => (infoVisible
                      ? { x: 209, y: 0, width: 101, height: 140, top: 0, right: 310, bottom: 140, left: 209, toJSON: () => ({}) }
                      : { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) });
                  }
                }}
              />
            </div>
            <span data-testid="dock-width">{dock ? String(dock.widthPx) : "none"}</span>
          </div>
        </div>
      );
    }

    const makeRows = (priceOffset: number): LadderRow[] => Array.from({ length: 20 }, (_, i) => ({
      key: `r${i}`,
      price: i >= 10 && i <= 15 ? 70_000 + priceOffset - (i - 10) * 100 : null,
      ask: null,
      bid: null,
      askRatio: 0,
      bidRatio: 0,
      current: i === 12,
      repeat: false,
      rate: null,
    }));

    const spy = vi.spyOn(window, "getComputedStyle");
    try {
      const view = render(<BookDockHarness rows={makeRows(0)} rateHidden={false} />);
      expect(createdObservers).toBe(1);
      expect(screen.getByTestId("dock-width").textContent).toBe("310");

      spy.mockClear();
      view.rerender(<BookDockHarness rows={makeRows(100)} rateHidden={false} />);
      view.rerender(<BookDockHarness rows={makeRows(200)} rateHidden={false} />);
      expect(createdObservers).toBe(1);
      expect(spy).not.toHaveBeenCalled();

      infoVisible = true;
      view.rerender(<BookDockHarness rows={makeRows(200)} rateHidden />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByTestId("dock-width").textContent).toBe("209");
    } finally {
      spy.mockRestore();
      vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
    }
  });
});

function LatchHarness({
  session,
  scopeKey,
  enabled,
  lastPrice,
  lastPriceAt,
  suppressViEnd = false,
  releasedVi,
}: {
  readonly session: ActiveExpectedSession | null;
  readonly scopeKey: string;
  readonly enabled: boolean;
  readonly lastPrice: number | null;
  readonly lastPriceAt?: UnixSeconds | null;
  readonly suppressViEnd?: boolean;
  readonly releasedVi?: ViReleaseMatch | null;
}) {
  const { state, foldToChip } = useExpectedSessionLatch({
    activeSession: session,
    scopeKey,
    enabled,
    lastPrice,
    lastPriceAt,
    previousClose: 70_000,
    suppressViEnd,
    releasedVi,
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
    expect(screen.getByTestId("outcome").textContent).toBe("none");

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

  it("동시호가 종료 틱보다 먼저 도착한 09:00 시가 체결을 고정해 이후 정규 체결가가 덮어쓰지 못하게 막는다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-11-18T08:59:59+09:00"));
    const endAt = Math.floor(Date.parse("2026-11-18T09:00:00+09:00") / 1000);
    const opening: ActiveAuctionSession = {
      kind: "auction",
      sessionKey: "auction:005930:1:opening",
      auctionKind: "opening",
      market: "krx",
      tone: "warning",
      badgeFull: "장전동시",
      badgeShort: "장전",
      fullLabel: "장전 동시호가 · KRX",
      startSecond: 8 * 3600 + 30 * 60,
      endSecond: 9 * 3600,
      endAt,
      remainingSec: 1,
      durationSec: 1800,
      expectedSeries: [{ t: endAt - 10, price: 71_200, qty: 500 }],
      outcomeLabel: "시가",
    };

    const view = render(
      <LatchHarness session={opening} scopeKey="005930:krx" enabled lastPrice={70_000} lastPriceAt={endAt - 600} />,
    );
    view.rerender(
      <LatchHarness session={opening} scopeKey="005930:krx" enabled lastPrice={71_400} lastPriceAt={endAt} />,
    );
    view.rerender(
      <LatchHarness session={opening} scopeKey="005930:krx" enabled lastPrice={71_800} lastPriceAt={endAt} />,
    );
    view.rerender(
      <LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={71_800} lastPriceAt={endAt} />,
    );
    expect(screen.getByTestId("phase").textContent).toBe("ended_hold");
    expect(screen.getByTestId("outcome").textContent).toBe("71400");

    view.rerender(
      <LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={72_500} lastPriceAt={endAt + 2} />,
    );
    expect(screen.getByTestId("outcome").textContent).toBe("71400");
  });

  it("combined에서 활성 NXT VI가 사라져 이전 해제 KRX VI로 폴백해도 가짜 종료 배너를 띄우지 않는다", () => {
    vi.useFakeTimers();
    const start = Math.floor(Date.parse("2026-11-18T10:15:00+09:00") / 1000);
    const nxtSession: ActiveViSession = {
      ...sampleViSession(),
      sessionKey: `vi:005930:nxt:up:${start}`,
      market: "nxt",
      badgeMarket: "NXT",
      fullLabel: "상승 VI · NXT",
      startedAt: start,
    };

    const view = render(
      <LatchHarness session={nxtSession} scopeKey="005930:combined" enabled lastPrice={70_000} />,
    );
    expect(screen.getByTestId("phase").textContent).toBe("active");

    view.rerender(
      <LatchHarness
        session={null}
        scopeKey="005930:combined"
        enabled
        lastPrice={70_000}
        releasedVi={{ market: "krx", triggeredAt: start - 2700, releasedAt: start - 2580 }}
      />,
    );
    expect(screen.getByTestId("phase").textContent).toBe("idle");
  });

  it("종료 전환 시 미확정 전일 종가를 결과 체결가로 표시하지 않고 종료 이전 가격 변동을 고정하지 않는다", () => {
    vi.useFakeTimers();
    const endAt = Math.floor(Date.parse("2026-11-18T09:00:00+09:00") / 1000);
    vi.setSystemTime(endAt * 1000);
    const opening: ActiveAuctionSession = {
      kind: "auction",
      sessionKey: "auction:005930:1:opening",
      auctionKind: "opening",
      market: "krx",
      tone: "warning",
      badgeFull: "장전동시",
      badgeShort: "장전",
      fullLabel: "장전 동시호가 · KRX",
      startSecond: 8 * 3600 + 30 * 60,
      endSecond: 9 * 3600,
      endAt,
      remainingSec: 1,
      durationSec: 1800,
      expectedSeries: [{ t: endAt - 10, price: 71_200, qty: 500 }],
      outcomeLabel: "시가",
    };

    const view = render(
      <LatchHarness session={opening} scopeKey="005930:krx" enabled lastPrice={70_000} lastPriceAt={endAt - 600} />,
    );
    view.rerender(
      <LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={70_300} lastPriceAt={endAt - 1} />,
    );
    expect(screen.getByTestId("phase").textContent).toBe("ended_hold");
    expect(screen.getByTestId("outcome").textContent).toBe("none");

    view.rerender(
      <LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={71_400} lastPriceAt={endAt} />,
    );
    expect(screen.getByTestId("outcome").textContent).toBe("71400");

    view.rerender(
      <LatchHarness session={null} scopeKey="005930:krx" enabled lastPrice={72_900} lastPriceAt={endAt + 3} />,
    );
    expect(screen.getByTestId("outcome").textContent).toBe("71400");
  });

  it("combined 보기 15:20 시작·15:30 종료 경계에서 useViSession이 활성 NXT VI 이력에 KRX 동시호가 예상체결을 오염 기록하지 않는다", () => {
    vi.useFakeTimers();
    const at = (clock: string) => Math.floor(Date.parse(`2026-11-18T${clock}+09:00`) / 1000);
    const hydrateSpy = vi.spyOn(expectedHistoryStore, "hydrate").mockResolvedValue(undefined);
    expectedHistoryStore.clear();

    function BoundaryHarness({ nowSeconds, frameTime, nxtVi }: { nowSeconds: UnixSeconds; frameTime: UnixSeconds; nxtVi: ViState }) {
      const market = resolveLadderMarket({
        book: {
          phase: "live",
          view: {
            t: frameTime,
            asks: [{ price: 70_100, quantity: 100, change: 0 }],
            bids: [{ price: 70_000, quantity: 200, change: 0 }],
            totalAsk: 100,
            totalBid: 200,
            expected: { price: 70_800, qty: 250 },
          },
        },
        afterHours: null,
        lastPrice: 70_000,
        previousClose: 69_500,
        fundamentals: undefined,
        symbolKind: "common",
        replay: { kind: "live" },
        vi: null,
        nxtVi,
        venue: "combined",
        nxtEnabled: true,
        nowSeconds,
        skipSpreadGap: false,
      });
      const viState = useViSession("005930", market.venueVi, market.expected, true, true, market.liveView?.t ?? null);
      return <div data-testid="vi-kind">{viState.kind}</div>;
    }

    const startTrig = at("15:19:30");
    const startNxtVi: ViState = {
      symbol: "005930",
      market: "nxt",
      active: true,
      direction: "down",
      triggerPrice: 70_000,
      base: 70_500,
      triggeredAt: startTrig,
      releasedAt: null,
    };
    vi.setSystemTime(at("15:19:59") * 1000);
    const view = render(<BoundaryHarness nowSeconds={at("15:19:59")} frameTime={at("15:20:00")} nxtVi={startNxtVi} />);
    expect(screen.getByTestId("vi-kind").textContent).toBe("inactive");
    expect(expectedHistoryStore.get("005930", "nxt", startTrig)).toEqual([]);

    const endTrig = at("15:29:30");
    const endNxtVi: ViState = {
      ...startNxtVi,
      triggeredAt: endTrig,
    };
    vi.setSystemTime(at("15:30:00") * 1000);
    view.rerender(<BoundaryHarness nowSeconds={at("15:30:00")} frameTime={at("15:29:59")} nxtVi={endNxtVi} />);
    expect(screen.getByTestId("vi-kind").textContent).toBe("inactive");
    expect(expectedHistoryStore.get("005930", "nxt", endTrig)).toEqual([]);

    hydrateSpy.mockRestore();
    expectedHistoryStore.clear();
  });
});
