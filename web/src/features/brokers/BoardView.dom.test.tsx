// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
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

test("외국계 창구에만 외국계 이름표가 붙고 순위는 작은 숫자 하나다", () => {
  const tracks: readonly BrokerTrack[] = [
    { ...TRACKS[0]!, code: "033", name: "JP모간" },
    { ...TRACKS[0]!, code: "151", name: "키움" },
  ];
  render(<BoardView tracks={tracks} axis={AXIS} gaps={[]} mode="bars" cursor={null} onCursor={() => {}} />);

  const cards = screen.getAllByTestId("broker-card");
  expect(cards.map((card) => card.querySelector(".win-tag")?.textContent ?? null)).toEqual(["외국계", null]);
  expect(cards.every((card) => card.classList.contains("win-card"))).toBe(true);
  expect(screen.getAllByTestId("broker-rank").map((rank) => rank.textContent)).toEqual(["1", "2"]);
  expect(screen.queryByText("외", { exact: true })).toBeNull();
});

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
  render(
    <BoardView
      tracks={TRACKS}
      overflow={overflow}
      axis={AXIS}
      gaps={[]}
      mode="both"
      cursor={null}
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
  expect(cards[1]!.tagName).toBe("DIV");
  expect(cards[1]!.hasAttribute("aria-pressed")).toBe(false);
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
      onCursor={() => {}}
    />,
  );

  const grid = container.querySelector(".br-cards") as HTMLElement;
  expect(grid.hasAttribute("data-cols")).toBe(false);
  expect(grid.style.gridTemplateRows).toBe("");

  const ranks = screen.getAllByTestId("broker-rank");
  expect(ranks.map((el) => el.textContent)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  expect(ranks.some((el) => el.hasAttribute("data-top"))).toBe(false);

  const mags = screen.getAllByTestId("broker-magnitude");
  expect(mags).toHaveLength(10);
  expect(mags[0]!.textContent).toBe("17%");
  const firstFill = mags[0]!.querySelector(".br-mag-fill") as HTMLElement;
  expect(firstFill.style.width).toBe("100.0%");

  const scales = screen.getAllByTestId("broker-bar-scale");
  expect(scales).toHaveLength(10);
  expect(scales[0]!.textContent).toBe("최대 500");

  expect(screen.getAllByTestId("broker-hour-line")).toHaveLength(50);

  const axes = screen.getAllByTestId("broker-time-axis");
  expect(axes).toHaveLength(10);
  for (const axisStart of axes) expect(axisStart.textContent).toBe("09:00");
  const cards = screen.getAllByTestId("broker-card");
  for (const card of cards) {
    expect(card.querySelector('[data-testid="broker-time-axis"]')).not.toBeNull();
    expect(card.querySelector('[data-testid="broker-bar-scale"]')).not.toBeNull();
  }
});

test("복합 모드는 건수·추정가를 한 줄에 보이고 최근 건 목록은 없고 분봉이 없으면 대시를 보인다", () => {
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
      onCursor={() => {}}
    />,
  );

  const lines = screen.getAllByTestId("broker-numbers");
  expect(lines).toHaveLength(2);
  expect(lines[0]!.getAttribute("data-mode")).toBe("both");
  expect(lines[0]!.querySelector('[data-testid="broker-event-count"]')!.textContent).toBe("4");
  expect(lines[0]!.querySelector('[data-testid="broker-est-price"]')!.textContent).toBe("72,000");
  expect(lines[0]!.querySelector('[data-testid="broker-est-price"]')!.getAttribute("title")).toBe("추정매수가");
  expect(screen.queryAllByTestId("broker-number-row")).toHaveLength(0);

  expect(lines[1]!.querySelector('[data-testid="broker-est-price"]')!.getAttribute("title")).toBe("추정매도가");
  expect(lines[1]!.querySelector('[data-testid="broker-event-count"]')!.textContent).toBe("2");
  expect(lines[1]!.querySelector('[data-testid="broker-est-price"]')!.textContent).toBe("72,200");

  rerender(
    <BoardView
      tracks={pair}
      bars={[]}
      axis={AXIS}
      gaps={[]}
      mode="both"
      cursor={null}
      onCursor={() => {}}
    />,
  );
  expect(screen.getAllByTestId("broker-est-price")[0]!.textContent).toBe("-");
});

test("숫자 모드는 표 머리 없이 시각/증감 2열 목록과 큰 건 강조를 그리고 건수는 title에 둔다", () => {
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
      onCursor={() => {}}
    />,
  );

  const grid = container.querySelector(".br-cards") as HTMLElement;
  expect(grid.getAttribute("data-mode")).toBe("numbers");
  expect(grid.style.gridTemplateRows).toBe("");

  expect(screen.getByTestId("broker-card").getAttribute("title")).toBe("키움 · 4건");
  expect(screen.getByTestId("broker-magnitude").textContent).toBe("50%");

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

test("큰 값은 만·억으로 줄이고 전체 값은 title에 둔다", () => {
  const track: BrokerTrack = {
    code: "151",
    name: "키움",
    cumulative: 12_345_678,
    events: [
      { t: at("09:01:00"), net: 123_456, cumulative: 123_456, first: true, gap: false },
      { t: at("09:02:00"), net: 12_222_222, cumulative: 12_345_678, first: false, gap: false },
    ],
  };
  render(<BoardView tracks={[track]} totalAbs={12_345_678} axis={AXIS} gaps={[]} mode="numbers" cursor={null} onCursor={() => {}} />);
  const cumulative = screen.getByTestId("broker-cumulative");
  expect(cumulative.textContent).toBe("+1,235만");
  expect(cumulative.getAttribute("title")).toBe("+12,345,678");
  const rows = screen.getAllByTestId("broker-number-row");
  expect(rows[1]!.textContent).toBe("09:01+12만");
  expect(rows[1]!.querySelector("em")!.getAttribute("title")).toBe("+123,456");
});

test("숫자 목록은 카드 높이가 바뀌면 보이는 줄 수를 다시 잰다", () => {
  const measured: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { measured.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const events = Array.from({ length: 60 }, (_, index) => ({ t: at("09:00:00") + index * 5, net: 10, cumulative: 10 * (index + 1), first: index === 0, gap: false }));
  const track: BrokerTrack = { code: "151", name: "키움", cumulative: 600, events };
  render(<BoardView tracks={[track]} totalAbs={600} axis={AXIS} gaps={[]} mode="numbers" cursor={null} onCursor={() => {}} />);
  const before = screen.getAllByTestId("broker-number-row").length;
  const nums = screen.getByTestId("broker-numbers");
  Object.defineProperty(nums, "clientHeight", { configurable: true, value: 640 });
  act(() => measured.forEach((callback) => callback()));
  expect(screen.getAllByTestId("broker-number-row").length).toBeGreaterThan(before);
});
