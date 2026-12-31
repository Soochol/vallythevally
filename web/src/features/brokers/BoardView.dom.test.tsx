// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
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

test("거래원 이름 옆에 이름표가 없고 순위는 작은 숫자 하나다", () => {
  const tracks: readonly BrokerTrack[] = [
    { ...TRACKS[0]!, code: "033", name: "JP모간" },
    { ...TRACKS[0]!, code: "151", name: "키움" },
  ];
  render(<BoardView tracks={tracks} axis={AXIS} gaps={[]} mode="bars" cursor={null} onCursor={() => {}} />);

  const cards = screen.getAllByTestId("broker-card");
  expect(cards.every((card) => card.querySelector(".win-tag") === null)).toBe(true);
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

test("막대 모드는 순위 배지와 정각 눈금을 그린다", () => {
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

  expect(screen.getAllByTestId("broker-hour-line")).toHaveLength(50);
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
  render(<BoardView tracks={[track]} axis={AXIS} gaps={[]} mode="numbers" cursor={null} onCursor={() => {}} />);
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
  render(<BoardView tracks={[track]} axis={AXIS} gaps={[]} mode="numbers" cursor={null} onCursor={() => {}} />);
  const before = screen.getAllByTestId("broker-number-row").length;
  const nums = screen.getByTestId("broker-numbers");
  Object.defineProperty(nums, "clientHeight", { configurable: true, value: 640 });
  act(() => measured.forEach((callback) => callback()));
  expect(screen.getAllByTestId("broker-number-row").length).toBeGreaterThan(before);
});
