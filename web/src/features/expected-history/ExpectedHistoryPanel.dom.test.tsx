// @vitest-environment happy-dom
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callAuctionAt } from "../../lib/callAuction";
import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { expectedHistoryStore } from "../../stores/realtime";
import { useViSession, type ViViewState } from "../../stores/viSession";
import { installDomShims } from "../../test/domSetup";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ViState } from "../../api/generated/ViState";
import { DialogFrame } from "../../ui/DialogParts";
import type { LadderRow } from "../market-window/ladder";
import { ladderInput } from "../../test/ladderInput";
import { resolveLadderMarket } from "../market-window/ladderMarket";
import { ExpectedHeaderBar } from "../order/ExpectedHeaderBar";
import type { DockPlacement } from "./emptyRowDock";
import { ExpectedChart } from "./ExpectedChart";
import { DockedExpectedPanel, EndedExpectedPanel, FloatingExpectedPanel } from "./ExpectedHistoryPanel";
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

const DETAIL_DOCK: DockPlacement = {
  position: "top",
  startRow: 0,
  rowCount: 7,
  topPx: 4,
  leftPx: 0,
  heightPx: 168,
  widthPx: 320,
  showDetails: true,
};

const COMPACT_DOCK: DockPlacement = { ...DETAIL_DOCK, rowCount: 3, heightPx: 72, widthPx: 260, showDetails: false };

describe("ExpectedChart 및 예상체결 패널", () => {
  it("거래량 막대 높이는 대금이 아니라 예상체결량(주)에 비례하고 마지막 막대만 지금으로 표시한다", () => {
    const { container } = render(
      <ExpectedChart session={sampleViSession()} previousClose={70_000} widthPx={300} heightPx={120} />,
    );
    const bars = [...container.querySelectorAll("rect.xh-bar")];
    expect(bars).toHaveLength(2);
    expect(Number(bars[0]!.getAttribute("height")) / Number(bars[1]!.getAttribute("height"))).toBeCloseTo(2, 1);
    expect(bars.map((bar) => bar.hasAttribute("data-now"))).toEqual([false, true]);
  });

  it("기준선은 하나만 두고 VI는 발동가, 동시호가는 전일 종가를 가격과 함께 적는다", () => {
    const start = sampleViSession().startedAt!;
    const near: ActiveViSession = { ...sampleViSession(), expectedSeries: [{ t: start + 10, price: 77_300, qty: 100 }] };
    const { rerender } = render(<ExpectedChart session={near} previousClose={77_100} widthPx={300} heightPx={120} />);
    expect(screen.getByTestId("expected-reference").textContent).toBe("발동 77,000");

    const auction: ActiveAuctionSession = {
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
      remainingSec: 600,
      durationSec: 1800,
      expectedSeries: [{ t: Math.floor(Date.parse("2026-11-18T08:50:00+09:00") / 1000), price: 77_300, qty: 100 }],
      outcomeLabel: "시가",
    };
    rerender(<ExpectedChart session={auction} previousClose={77_100} widthPx={300} heightPx={120} />);
    expect(screen.getByTestId("expected-reference").textContent).toBe("전일 77,100");
  });

  it("예상가가 전일보다 오르면 up, 내리면 down 색으로 그린다", () => {
    const session = sampleViSession();
    const { container, rerender } = render(<ExpectedChart session={session} previousClose={70_000} widthPx={300} heightPx={120} />);
    const tone = () => container.querySelector("svg.xh-chart-svg")!.getAttribute("data-tone");
    expect(tone()).toBe("up");
    rerender(<ExpectedChart session={session} previousClose={120_000} widthPx={300} heightPx={120} />);
    expect(tone()).toBe("down");
  });

  it("빈 예상체결 차트는 진행 중이면 대기 문구를, 종료 후에는 이 날은 자료가 없습니다를 보인다", () => {
    const emptySession = { ...sampleViSession(), expectedSeries: [] };
    const { rerender } = render(
      <ExpectedChart session={emptySession} previousClose={70_000} widthPx={248} heightPx={56} testId="empty-chart" />,
    );
    expect(screen.getByTestId("empty-chart").textContent).toBe("대기 · 첫 예상체결을 기다리는 중");

    rerender(<ExpectedChart session={emptySession} previousClose={70_000} widthPx={248} heightPx={56} ended testId="empty-chart" />);
    expect(screen.getByTestId("empty-chart").textContent).toBe("이 날은 자료가 없습니다");
  });

  it("도킹 패널은 region 역할과 aria-live off를 가지며 예상가·등락률·수량만 적고 바깥 클릭을 가로채지 않는다", () => {
    const onOutsideClick = vi.fn();
    render(
      <div>
        <button type="button" onClick={onOutsideClick}>주문 칸</button>
        <DockedExpectedPanel session={sampleViSession()} previousClose={80_000} dock={DETAIL_DOCK} />
      </div>,
    );

    const panel = screen.getByRole("region", { name: "예상체결 추이" });
    expect(panel.getAttribute("aria-live")).toBe("off");
    expect(panel.getAttribute("data-mode")).toBe("docked");
    expect(screen.getByTestId("order-vi-expected-latest").textContent).toBe("100,000+25.00%500주");
    expect(panel.querySelector("button")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "주문 칸" }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
  });

  it("떠 있는 패널도 바깥 클릭을 소비하지 않고 Esc로 닫힌다", () => {
    const onClose = vi.fn();
    const onOutsideClick = vi.fn();
    render(
      <div>
        <button type="button" onClick={onOutsideClick}>주문 칸</button>
        <FloatingExpectedPanel session={sampleViSession()} previousClose={70_000} onClose={onClose} />
      </div>,
    );

    expect(screen.getByTestId("order-expected-popover").getAttribute("data-mode")).toBe("mini");
    fireEvent.click(screen.getByRole("button", { name: "주문 칸" }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("종료 패널은 실제 체결가와 예상 대비 차이, 체결가 마커를 표시한다", () => {
    const { container } = render(
      <EndedExpectedPanel session={sampleViSession()} previousClose={70_000} outcomePrice={100_500} onClose={vi.fn()} />,
    );
    const card = screen.getByRole("region", { name: "상승 VI · KRX 종료 결과" });
    expect(card.hasAttribute("data-ended")).toBe(true);
    expect(card.textContent).toContain("해제가");
    expect(card.textContent).toContain("100,500");
    expect(card.textContent).toContain("예상 대비 +500");
    expect(container.querySelector("circle.xh-outcome-dot")).not.toBeNull();
  });

  it("세션 시작보다 늦게 수집된 이력만 시작 시각을 적고 선도 그 시각부터 그린다", () => {
    const base = sampleViSession();
    const lateStart = (base.startedAt ?? 0) + 45;
    const partialSession: ActiveViSession = {
      ...base,
      expectedSeries: [{ t: lateStart, price: 77_200, qty: 400 }],
      coverageFrom: lateStart,
    };
    const { container, rerender } = render(<DockedExpectedPanel session={partialSession} previousClose={70_000} dock={COMPACT_DOCK} />);
    expect(screen.getByTestId("expected-coverage").textContent).toBe("◔ 10:00:45부터");
    expect(container.querySelector("path.xh-line")!.getAttribute("d")).not.toMatch(/^M0\.0,/);

    rerender(<FloatingExpectedPanel session={partialSession} previousClose={70_000} onClose={vi.fn()} />);
    expect(screen.getByTestId("expected-coverage").textContent).toBe("◔ 10:00:45부터");

    rerender(<DockedExpectedPanel session={base} previousClose={70_000} dock={DETAIL_DOCK} />);
    expect(screen.queryByTestId("expected-coverage")).toBeNull();
    expect(container.querySelector("path.xh-line")!.getAttribute("d")).toMatch(/^M0\.0,/);

    const t085002 = Math.floor(Date.parse("2026-11-18T08:50:02+09:00") / 1000);
    const auction = callAuctionAt(t085002, { venue: "combined", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })!;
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

  const headerViState: ViViewState = {
    kind: "active",
    sessionKey: "005930:krx:up:1",
    trigger: {
      symbol: "005930",
      market: "krx",
      active: true,
      direction: "up",
      triggerPrice: 77_000,
      base: 70_000,
      triggeredAt: Math.floor(Date.parse("2026-11-18T10:00:00+09:00") / 1000),
      releasedAt: null,
    },
    elapsedSec: 90,
    remainingSec: 30,
    expectedSeries: [{ t: Math.floor(Date.parse("2026-11-18T10:00:05+09:00") / 1000), price: 77_200, qty: 300 }],
    trapAlert: { reason: "price_drop", changePct: -1.2, detectedAt: 100 },
  };

  it("머리 줄은 패널이 열려 있으면 예상가를 숨기고 접히면 보이며, 경보와 진행 비율은 늘 싣는다", () => {
    const onToggle = vi.fn();
    const header = (expanded: boolean) => (
      <ExpectedHeaderBar
        variant="book"
        viState={headerViState}
        auctionState={{ kind: "inactive" }}
        previousClose={70_000}
        panelControl={{ expanded, docked: expanded, usesMiniCard: false, onToggle }}
      />
    );
    const { rerender } = render(header(true));
    const top = screen.getByTestId("order-vi-top");
    expect(screen.queryByTestId("order-vi-expected-latest")).toBeNull();
    expect(top.style.getPropertyValue("--xh-progress")).toBe("0.75");
    expect(screen.getByTestId("order-vi-trap").getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("order-vi-trap").textContent).toBe("막판급락");

    fireEvent.keyDown(top.querySelector("button.od-xhead-main")!, { key: "Escape" });
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(header(false));
    expect(screen.getByTestId("order-vi-expected-latest").textContent).toContain("77,200");
    expect(screen.getByTestId("order-vi-trap").textContent).toBe("막판급락");
    fireEvent.keyDown(top.querySelector("button.od-xhead-main")!, { key: "Escape" });
    expect(onToggle).toHaveBeenCalledTimes(1);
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

  it("도킹 패널은 실제 .xh-panel-body 크기로 차트를 그린다", () => {
    const triggers: (() => void)[] = [];
    class ManualResizeObserver {
      private readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        triggers.push(() => this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", ManualResizeObserver);
    const { container } = render(<DockedExpectedPanel session={sampleViSession()} previousClose={70_000} dock={COMPACT_DOCK} />);
    const viewBox = () => screen.getByTestId("order-vi-sparkline").getAttribute("viewBox");
    expect(viewBox()).toBe("0 0 260 44");

    const body = container.querySelector<HTMLElement>(".xh-panel-body")!;
    Object.defineProperty(body, "clientWidth", { configurable: true, value: 240 });
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 31 });
    act(() => {
      for (const trigger of triggers) trigger();
    });
    expect(viewBox()).toBe("0 0 240 31");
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
      askUnreceived: false,
      bidUnreceived: false,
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
      askUnreceived: false,
      bidUnreceived: false,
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
      askUnreceived: false,
      bidUnreceived: false,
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
      const market = resolveLadderMarket(ladderInput({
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
        lastPrice: 70_000,
        previousClose: 69_500,
        fundamentals: undefined,
        symbolKind: "common",
        replay: { kind: "live" },
        nxtVi,
        venue: "combined",
        nxtEnabled: true,
        nowSeconds,
        skipSpreadGap: false,
      }));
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
