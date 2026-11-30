// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import type { BoardAxis, BrokerTrack } from "./board";
import { BoardView } from "./BoardView";

const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;

const AXIS: BoardAxis = { from: at("09:00:00"), to: at("09:10:00") };
const TRACKS: readonly BrokerTrack[] = [
  {
    code: "151",
    name: "키움",
    cumulative: 400,
    events: [
      { t: at("09:02:00"), net: 100, cumulative: 100, first: true, gap: false },
      { t: at("09:05:00"), net: 300, cumulative: 400, first: false, gap: false },
    ],
  },
];

beforeEach(() => {
  installDomShims();
});

resetDomAfterEach();

test("같은 분 구간 안의 포인터 이동은 onCursor를 중복 호출하지 않고 커서 위치만 갱신한다", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const onCursor = vi.fn();
  const { container } = render(
    <BoardView
      tracks={TRACKS}
      axis={AXIS}
      gaps={[]}
      mode="bars"
      cursor={null}
      selected={null}
      onSelect={() => {}}
      onCursor={onCursor}
    />,
  );

  const bars = screen.getByTestId("broker-bars");
  vi.spyOn(bars, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 200,
    bottom: 64,
    width: 200,
    height: 64,
    toJSON: () => ({}),
  });

  fireEvent.pointerMove(bars, { clientX: 42 });
  fireEvent.pointerMove(bars, { clientX: 46 });
  expect(frames).toHaveLength(1);
  expect(onCursor).not.toHaveBeenCalled();

  frames.shift()!(16);
  expect(onCursor).toHaveBeenCalledTimes(1);
  expect(onCursor).toHaveBeenLastCalledWith(at("09:02:59"));
  const body = container.querySelector(".br-body") as HTMLElement;
  expect(body.style.getPropertyValue("--br-cursor")).toBe("23%");

  fireEvent.pointerMove(bars, { clientX: 50 });
  frames.shift()!(32);
  expect(onCursor).toHaveBeenCalledTimes(1);
  expect(body.style.getPropertyValue("--br-cursor")).toBe("25%");

  fireEvent.pointerMove(bars, { clientX: 110 });
  frames.shift()!(48);
  expect(onCursor).toHaveBeenCalledTimes(2);
  expect(onCursor).toHaveBeenLastCalledWith(at("09:05:59"));

  fireEvent.pointerLeave(bars);
  expect(onCursor).toHaveBeenCalledTimes(3);
  expect(onCursor).toHaveBeenLastCalledWith(null);
  expect(body.style.getPropertyValue("--br-cursor")).toBe("");
});

test("overflow가 주어지면 구분선 아래에 data-outside 카드를 붙이고 구분선에는 broker-card를 두지 않는다", () => {
  const overflow: readonly BrokerTrack[] = [
    {
      code: "181",
      name: "대신",
      cumulative: 50,
      events: [{ t: at("09:03:00"), net: 50, cumulative: 50, first: true, gap: false }],
    },
    {
      code: "191",
      name: "하나",
      cumulative: -30,
      events: [{ t: at("09:04:00"), net: -30, cumulative: -30, first: true, gap: false }],
    },
  ];
  const onSelect = vi.fn();
  render(
    <BoardView
      tracks={TRACKS}
      overflow={overflow}
      axis={AXIS}
      gaps={[]}
      mode="both"
      cursor={null}
      selected={null}
      onSelect={onSelect}
      onCursor={() => {}}
    />,
  );

  const divider = screen.getByTestId("broker-outside-divider");
  expect(divider.textContent).toBe("상위 10 밖 · 2곳");
  expect(divider.getAttribute("data-testid")).not.toBe("broker-card");

  const cards = screen.getAllByTestId("broker-card");
  expect(cards).toHaveLength(3);
  expect(cards[0]!.hasAttribute("data-outside")).toBe(false);
  expect(cards[1]!.hasAttribute("data-outside")).toBe(true);
  expect(cards[2]!.hasAttribute("data-outside")).toBe(true);

  fireEvent.click(cards[1]!);
  expect(onSelect).toHaveBeenCalledWith("181");
});

test("막대 모드는 순위 배지·규모 막대·축척 표지·정각 눈금과 열 마지막 카드 시간축을 그린다", () => {
  const tenTracks: readonly BrokerTrack[] = Array.from({ length: 10 }, (_, index) => {
    const qty = (10 - index) * 100 * (index % 2 === 0 ? 1 : -1);
    return {
      code: String(100 + index),
      name: `사${index + 1}`,
      cumulative: qty,
      events: [
        { t: at("09:05:00"), net: qty / 2, cumulative: qty / 2, first: true, gap: false },
        { t: at("11:15:00"), net: qty / 2, cumulative: qty, first: false, gap: false },
      ],
    };
  });
  const dayAxis: BoardAxis = { from: at("09:00:00"), to: at("14:30:00") };

  const { container } = render(
    <BoardView
      tracks={tenTracks}
      totalAbs={6000}
      axis={dayAxis}
      gaps={[]}
      mode="bars"
      cursor={null}
      selected={null}
      onSelect={() => {}}
      onCursor={() => {}}
    />,
  );

  const grid = container.querySelector(".br-cards") as HTMLElement;
  expect(grid.getAttribute("data-cols")).toBe("2");
  expect(grid.style.gridTemplateRows).toBe("repeat(5, auto)");

  const ranks = screen.getAllByTestId("broker-rank");
  expect(ranks.map((el) => el.textContent)).toEqual(["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"]);
  expect(ranks[0]!.hasAttribute("data-top")).toBe(true);
  expect(ranks[2]!.hasAttribute("data-top")).toBe(true);
  expect(ranks[3]!.hasAttribute("data-top")).toBe(false);

  const mags = screen.getAllByTestId("broker-magnitude");
  expect(mags).toHaveLength(10);
  expect(mags[0]!.textContent).toBe("17%");
  const firstFill = mags[0]!.querySelector(".br-mag-fill") as HTMLElement;
  expect(firstFill.style.width).toBe("100.0%");

  const scales = screen.getAllByTestId("broker-bar-scale");
  expect(scales).toHaveLength(10);
  expect(scales[0]!.textContent).toBe("±500");

  expect(screen.getAllByTestId("broker-hour-line")).toHaveLength(50);

  const axes = screen.getAllByTestId("broker-time-axis");
  expect(axes).toHaveLength(2);
  expect(axes[0]!.textContent).toBe("09:0011:0013:0014:30");
  const cards = screen.getAllByTestId("broker-card");
  expect(cards[4]!.querySelector('[data-testid="broker-time-axis"]')).not.toBeNull();
  expect(cards[9]!.querySelector('[data-testid="broker-time-axis"]')).not.toBeNull();
  expect(cards[0]!.querySelector('[data-testid="broker-time-axis"]')).toBeNull();
});

test("복합 모드는 숫자 레일에 건수·추정가·최근 3건을 보이고 분봉이 없으면 대시를 보인다", () => {
  const pair: readonly BrokerTrack[] = [
    {
      code: "151",
      name: "키움",
      cumulative: 700,
      events: [
        { t: at("09:01:00"), net: 100, cumulative: 100, first: true, gap: false },
        { t: at("09:02:00"), net: 100, cumulative: 200, first: false, gap: false },
        { t: at("09:03:00"), net: 200, cumulative: 400, first: false, gap: false },
        { t: at("09:04:00"), net: 300, cumulative: 700, first: false, gap: false },
      ],
    },
    {
      code: "143",
      name: "한투",
      cumulative: -500,
      events: [
        { t: at("09:02:00"), net: -200, cumulative: -200, first: true, gap: false },
        { t: at("09:04:00"), net: -300, cumulative: -500, first: false, gap: false },
      ],
    },
  ];
  const bars: readonly Bar[] = [
    { t: at("09:01:00"), o: 70_000, h: 70_000, l: 70_000, c: 70_000, v: 10 },
    { t: at("09:02:00"), o: 71_000, h: 71_000, l: 71_000, c: 71_000, v: 10 },
    { t: at("09:03:00"), o: 72_000, h: 72_000, l: 72_000, c: 72_000, v: 10 },
    { t: at("09:04:00"), o: 73_000, h: 73_000, l: 73_000, c: 73_000, v: 10 },
  ];

  const { rerender } = render(
    <BoardView
      tracks={pair}
      bars={bars}
      axis={AXIS}
      gaps={[]}
      mode="both"
      cursor={null}
      selected={null}
      onSelect={() => {}}
      onCursor={() => {}}
    />,
  );

  const rails = screen.getAllByTestId("broker-numbers");
  expect(rails).toHaveLength(2);
  expect(rails[0]!.textContent).toContain("건수");
  expect(rails[0]!.textContent).toContain("추정매수가");
  expect(rails[0]!.querySelector('[data-testid="broker-event-count"]')!.textContent).toBe("4");
  expect(rails[0]!.querySelector('[data-testid="broker-est-price"]')!.textContent).toBe("72,000");
  const kiwoomRecent = rails[0]!.querySelectorAll('[data-testid="broker-number-row"]');
  expect(kiwoomRecent).toHaveLength(3);
  expect(kiwoomRecent[0]!.textContent).toBe("09:04+300");
  expect(kiwoomRecent[2]!.textContent).toBe("09:02+100");

  expect(rails[1]!.textContent).toContain("추정매도가");
  expect(rails[1]!.querySelector('[data-testid="broker-event-count"]')!.textContent).toBe("2");
  expect(rails[1]!.querySelector('[data-testid="broker-est-price"]')!.textContent).toBe("72,200");

  rerender(
    <BoardView
      tracks={pair}
      bars={[]}
      axis={AXIS}
      gaps={[]}
      mode="both"
      cursor={null}
      selected={null}
      onSelect={() => {}}
      onCursor={() => {}}
    />,
  );
  expect(screen.getAllByTestId("broker-est-price")[0]!.textContent).toBe("-");
});

test("숫자 모드는 요약 줄·시각/증감 2열 머리와 큰 건 강조를 그린다", () => {
  const track: BrokerTrack = {
    code: "151",
    name: "키움",
    cumulative: 900,
    events: [
      { t: at("09:01:00"), net: 100, cumulative: 100, first: true, gap: false },
      { t: at("09:02:00"), net: 500, cumulative: 600, first: false, gap: false },
      { t: at("09:03:00"), net: 100, cumulative: 700, first: false, gap: false },
      { t: at("09:04:00"), net: 200, cumulative: 900, first: false, gap: false },
    ],
  };

  const { container } = render(
    <BoardView
      tracks={[track]}
      totalAbs={1800}
      axis={AXIS}
      gaps={[]}
      mode="numbers"
      cursor={null}
      selected={null}
      onSelect={() => {}}
      onCursor={() => {}}
    />,
  );

  const grid = container.querySelector(".br-cards") as HTMLElement;
  expect(grid.getAttribute("data-mode")).toBe("numbers");
  expect(grid.style.gridTemplateRows).toBe("");

  const summary = screen.getByTestId("broker-number-summary");
  expect(summary.textContent).toContain("비중50%");
  expect(summary.textContent).toContain("건수4");
  expect(summary.textContent).toContain("마지막 순간+200");

  const head = screen.getByTestId("broker-number-head");
  expect(head.textContent).toBe("시각증감");
  expect(head.textContent).not.toContain("누적");

  const rows = screen.getAllByTestId("broker-number-row");
  expect(rows).toHaveLength(4);
  expect(rows[0]!.children).toHaveLength(2);
  expect(rows[0]!.textContent).toBe("09:04+200");
  expect(rows[0]!.hasAttribute("data-big")).toBe(false);

  expect(rows[2]!.textContent).toBe("09:02+500");
  expect(rows[2]!.hasAttribute("data-big")).toBe(true);
  expect(rows[2]!.getAttribute("data-side")).toBe("up");
  expect(rows[2]!.querySelector(".br-num-dot")).not.toBeNull();
});
