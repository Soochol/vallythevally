// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { FeedBroker } from "../../api/generated/FeedBroker";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { OTHER_BROKER_LABEL } from "./transfer";
import { TransferView } from "./TransferView";

const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const entry = (code: string, name: string, qty: number, qtyChange = 0): FeedBroker => ({ code, name, qty, qtyChange });

const SNAPSHOTS: readonly FeedBrokers[] = [
  { t: at("09:20:00"), sells: [entry("141", "삼성", 100), entry("042", "모간서울", 60)], buys: [entry("151", "키움", 100), entry("033", "JP모간", 60)] },
  { t: at("09:22:00"), sells: [entry("141", "삼성", 150), entry("042", "모간서울", 90)], buys: [entry("151", "키움", 150), entry("033", "JP모간", 90)] },
  { t: at("09:24:00"), sells: [entry("141", "삼성", 200), entry("042", "모간서울", 120)], buys: [entry("151", "키움", 200), entry("033", "JP모간", 120)] },
  { t: at("09:26:00"), sells: [entry("141", "삼성", 250), entry("042", "모간서울", 150)], buys: [entry("151", "키움", 250), entry("033", "JP모간", 150)] },
  { t: at("09:28:00"), sells: [entry("141", "삼성", 450), entry("042", "모간서울", 750)], buys: [entry("151", "키움", 850), entry("033", "JP모간", 150)] },
  { t: at("09:30:00"), sells: [entry("141", "삼성", 500), entry("042", "모간서울", 780)], buys: [entry("151", "키움", 900), entry("033", "JP모간", 180)] },
];

const BARS: readonly Bar[] = Array.from({ length: 11 }, (_, index) => {
  const minute = 20 + index;
  const surge = minute === 27 || minute === 28;
  return {
    t: at(`09:${String(minute).padStart(2, "0")}:00`),
    o: 71_000,
    h: 71_500,
    l: 70_900,
    c: surge ? 71_500 : 71_000,
    v: surge ? 500 : 60,
  };
});

const GAP_BEFORE = SNAPSHOTS.map(() => false);
const AXIS = { from: at("09:20:00"), to: at("09:30:00") };

beforeEach(() => {
  installDomShims();
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
});

resetDomAfterEach();

test("TransferView는 집계 단위 전환 없이 개별 창구 기준으로 동작하고 언마운트 뒤 다시 마운트해도 마지막 하위 옵션을 유지한다", () => {
  const first = render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);

  expect(screen.queryByRole("group", { name: "집계 단위" })).toBeNull();
  expect(screen.queryByRole("button", { name: "개별 창구" })).toBeNull();
  expect(screen.queryByRole("button", { name: "주체 그룹" })).toBeNull();
  const nodeNames = screen.getAllByTestId("broker-transfer-node").map((node) => node.getAttribute("data-name"));
  expect(nodeNames).toContain("모간서울");
  expect(nodeNames).toContain("키움");

  fireEvent.click(screen.getByRole("button", { name: "총량" }));
  fireEvent.click(screen.getByTestId("broker-transfer-toggle-other"));
  fireEvent.click(screen.getByTestId("broker-transfer-preset-peak"));

  expect(screen.getByRole("button", { name: "총량" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("broker-transfer-toggle-other").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByTestId("broker-transfer-preset-peak").getAttribute("aria-pressed")).toBe("true");

  first.unmount();

  render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);

  expect(screen.queryByRole("group", { name: "집계 단위" })).toBeNull();
  expect(screen.getByRole("button", { name: "총량" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("broker-transfer-toggle-other").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByTestId("broker-transfer-preset-peak").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByTestId("broker-transfer-events")).toBeNull();
  expect(screen.queryByTestId("broker-transfer-pairs")).toBeNull();
  expect(screen.queryByTestId("broker-transfer-details-toggle")).toBeNull();
  expect(screen.queryByTestId("broker-transfer-legend")).toBeNull();
});

test("이동 보기의 노드와 링크 색은 매도와 매수 두 가지뿐이고 피크와 확인 비율은 남는다", () => {
  const { container } = render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);

  const fills = screen
    .getAllByTestId("broker-transfer-node")
    .filter((node) => node.getAttribute("data-name") !== OTHER_BROKER_LABEL)
    .map((node) => [node.getAttribute("data-side"), node.querySelector("rect")!.getAttribute("fill")]);
  expect(fills.length).toBeGreaterThan(0);
  for (const [side, fill] of fills) expect(fill).toBe(side === "src" ? "var(--down)" : "var(--up)");

  expect(container.querySelector("linearGradient")).toBeNull();
  const linkFills = screen
    .getAllByTestId("broker-transfer-link")
    .filter((link) => link.getAttribute("data-src") !== OTHER_BROKER_LABEL && link.getAttribute("data-dst") !== OTHER_BROKER_LABEL)
    .map((link) => link.getAttribute("fill"));
  expect(linkFills.length).toBeGreaterThan(0);
  expect(new Set(linkFills)).toEqual(new Set(["var(--down)"]));

  expect(screen.getByTestId("broker-transfer-preset-peak").textContent).toBe("피크");
  expect(screen.getByTestId("broker-transfer-kpi").textContent).toMatch(/확인\d+%/);
});

test("이동 보기의 도구 줄과 요약 줄은 공용 줄 부품이고 선택 단추는 모두 같은 글자 단추다", () => {
  const { container } = render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);

  expect(container.querySelector(".br-tr-bar")!.classList.contains("win-toolbar")).toBe(true);
  expect(screen.getByTestId("broker-transfer-kpi").classList.contains("win-summary")).toBe(true);
  const rangeGroup = screen.getByRole("group", { name: "시간 범위" });
  expect(rangeGroup.getAttribute("data-variant")).toBe("plain");
  expect([...rangeGroup.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["전체", "60분", "30분", "10분"]);
  expect(screen.getByTestId("broker-transfer-preset-peak").classList.contains("win-text-btn")).toBe(true);
  expect(screen.getByTestId("broker-transfer-toggle-other").classList.contains("win-text-btn")).toBe(true);
});

test("포커스한 노드가 필터 전환으로 사라지면 모든 링크와 노드가 기본 투명도로 복귀한다", () => {
  const snapshotsWithOther: readonly FeedBrokers[] = [
    { t: at("09:20:00"), sells: [entry("141", "삼성", 100)], buys: [entry("151", "키움", 50)] },
    { t: at("09:22:00"), sells: [entry("141", "삼성", 300)], buys: [entry("151", "키움", 100)] },
    { t: at("09:24:00"), sells: [entry("141", "삼성", 500)], buys: [entry("151", "키움", 150)] },
  ];
  const barsWithOther: readonly Bar[] = [
    { t: at("09:20:00"), o: 71_000, h: 71_100, l: 70_900, c: 71_000, v: 500 },
    { t: at("09:22:00"), o: 71_000, h: 71_100, l: 70_900, c: 71_000, v: 500 },
    { t: at("09:24:00"), o: 71_000, h: 71_100, l: 70_900, c: 71_000, v: 500 },
  ];
  render(
    <TransferView
      snapshots={snapshotsWithOther}
      gapBefore={snapshotsWithOther.map(() => false)}
      gaps={[]}
      bars={barsWithOther}
      axis={{ from: at("09:20:00"), to: at("09:24:00") }}
    />,
  );

  const otherNode = screen.getAllByTestId("broker-transfer-node").find((node) => node.getAttribute("data-name") === OTHER_BROKER_LABEL);
  expect(otherNode).toBeTruthy();
  fireEvent.click(otherNode!);
  expect(screen.getByTestId("broker-transfer-focus")).toBeTruthy();

  fireEvent.click(screen.getByTestId("broker-transfer-toggle-other"));

  expect(screen.queryByTestId("broker-transfer-focus")).toBeNull();
  const links = screen.getAllByTestId("broker-transfer-link");
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(link.getAttribute("fill-opacity")).toBe("0.28");
  }
  for (const node of screen.getAllByTestId("broker-transfer-node")) {
    expect(node.getAttribute("opacity")).toBe("1");
  }
});

test("다른 날짜 스냅샷으로 바뀌면 이전 날짜의 사용자 선택 구간이 초기화되어 전체 구간이 표시된다", () => {
  const view = render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);
  const fullRange = screen.getByTestId("broker-transfer-range").textContent;

  const eventItem = screen.getAllByTestId("broker-transfer-pin")[0]!;
  fireEvent.click(eventItem);
  expect(screen.getByTestId("broker-transfer-preset-all").getAttribute("aria-pressed")).toBe("false");

  const nextDayOffset = 86_400;
  const nextSnapshots = SNAPSHOTS.map((snap) => ({ ...snap, t: snap.t + nextDayOffset }));
  const nextBars = BARS.map((bar) => ({ ...bar, t: bar.t + nextDayOffset }));
  const nextAxis = { from: AXIS.from + nextDayOffset, to: AXIS.to + nextDayOffset };

  view.rerender(<TransferView snapshots={nextSnapshots} gapBefore={GAP_BEFORE} gaps={[]} bars={nextBars} axis={nextAxis} />);

  expect(screen.getByTestId("broker-transfer-preset-all").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("broker-transfer-range").textContent).toBe(fullRange);
  expect(screen.getAllByTestId("broker-transfer-link").length).toBeGreaterThan(0);
});

test("브러시 SVG는 컨테이너 실측 폭을 viewBox로 사용하고 비등방성 왜곡 없이 12px 핸들을 유지한다", () => {
  const callbacks: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class ResizeObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);

  const brushWrap = screen.getByTestId("broker-transfer-brush");
  Object.defineProperty(brushWrap, "clientWidth", { value: 420, configurable: true });
  act(() => {
    for (const cb of callbacks) cb();
  });

  const brushSvg = brushWrap.querySelector("svg");
  expect(brushSvg?.getAttribute("viewBox")).toBe("0 0 420 36");
  expect(brushSvg?.getAttribute("preserveAspectRatio")).toBeNull();
  expect(Number(screen.getByTestId("broker-transfer-brush-left").getAttribute("width"))).toBeGreaterThanOrEqual(12);
  expect(Number(screen.getByTestId("broker-transfer-brush-right").getAttribute("width"))).toBeGreaterThanOrEqual(12);
});

test("60분 프리셋은 전체·60분·30분·10분·피크 순서로 노출되고 60분 이전 물량을 제외하며 언마운트 뒤에도 유지된다", () => {
  const longSnapshots: readonly FeedBrokers[] = [
    { t: at("08:59:00"), sells: [entry("101", "신한", 0)], buys: [entry("102", "대신", 0)] },
    { t: at("09:00:00"), sells: [entry("101", "신한", 0)], buys: [entry("102", "대신", 0)] },
    { t: at("09:10:00"), sells: [entry("101", "신한", 500)], buys: [entry("102", "대신", 500)] },
    {
      t: at("09:45:00"),
      sells: [entry("101", "신한", 500), entry("141", "삼성", 300, 300)],
      buys: [entry("102", "대신", 500), entry("151", "키움", 300, 300)],
    },
    {
      t: at("10:15:00"),
      sells: [entry("101", "신한", 500), entry("141", "삼성", 300), entry("042", "모간서울", 400, 400)],
      buys: [entry("102", "대신", 500), entry("151", "키움", 300), entry("033", "JP모간", 400, 400)],
    },
    {
      t: at("10:30:00"),
      sells: [entry("101", "신한", 500), entry("141", "삼성", 300), entry("042", "모간서울", 600)],
      buys: [entry("102", "대신", 500), entry("151", "키움", 300), entry("033", "JP모간", 600)],
    },
  ];
  const longBars: readonly Bar[] = [
    { t: at("09:00:00"), o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 0 },
    { t: at("09:10:00"), o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 500 },
    { t: at("09:45:00"), o: 70_500, h: 70_600, l: 70_400, c: 70_500, v: 300 },
    { t: at("10:15:00"), o: 71_000, h: 71_100, l: 70_900, c: 71_000, v: 400 },
    { t: at("10:30:00"), o: 71_200, h: 71_300, l: 71_100, c: 71_200, v: 200 },
  ];
  const longGapBefore = longSnapshots.map(() => false);
  const longAxis = { from: at("09:00:00"), to: at("10:30:00") };

  const first = render(
    <TransferView snapshots={longSnapshots} gapBefore={longGapBefore} gaps={[]} bars={longBars} axis={longAxis} />,
  );

  const presetGroup = screen.getByRole("group", { name: "시간 구간" });
  const presetLabels = within(presetGroup)
    .getAllByRole("button")
    .map((button) => button.textContent);
  expect(presetLabels).toEqual(["전체", "60분", "30분", "10분", "피크"]);

  expect(screen.getByTestId("broker-transfer-range").textContent).toBe("09:00~10:30 (90분)");
  expect(screen.getByTestId("broker-transfer-kpi").textContent).toContain("1,400");
  expect(screen.getAllByTestId("broker-transfer-node").map((node) => node.getAttribute("data-name"))).toContain("신한");

  fireEvent.click(screen.getByTestId("broker-transfer-preset-last60"));

  expect(screen.getByTestId("broker-transfer-preset-last60").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("broker-transfer-preset-all").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByTestId("broker-transfer-range").textContent).toBe("09:30~10:30 (60분)");
  expect(screen.getByTestId("broker-transfer-kpi").textContent).toContain("900");

  const last60NodeNames = screen.getAllByTestId("broker-transfer-node").map((node) => node.getAttribute("data-name"));
  expect(last60NodeNames).not.toContain("신한");
  expect(last60NodeNames).not.toContain("대신");
  expect(last60NodeNames).toContain("삼성");
  expect(last60NodeNames).toContain("키움");
  expect(last60NodeNames).toContain("모간서울");
  expect(last60NodeNames).toContain("JP모간");

  first.unmount();

  const remounted = render(
    <TransferView snapshots={longSnapshots} gapBefore={longGapBefore} gaps={[]} bars={longBars} axis={longAxis} />,
  );
  expect(screen.getByTestId("broker-transfer-preset-last60").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("broker-transfer-range").textContent).toBe("09:30~10:30 (60분)");
  remounted.unmount();

  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);
  const shortFullRange = screen.getByTestId("broker-transfer-range").textContent;
  fireEvent.click(screen.getByTestId("broker-transfer-preset-last60"));
  expect(screen.getByTestId("broker-transfer-preset-last60").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("broker-transfer-range").textContent).toBe(shortFullRange);
});

test("이벤트 핀은 키보드로 포커스해 Enter·Space로 고를 수 있고 경로는 접근 가능한 이름이 있다", () => {
  render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);
  const pin = screen.getAllByTestId("broker-transfer-pin")[0]!;
  expect(pin.getAttribute("tabindex")).toBe("0");
  expect(pin.getAttribute("role")).toBe("button");
  expect(pin.getAttribute("aria-label")).toMatch(/\d{2}:\d{2} 이동 이벤트 선택/);
  expect(pin.getAttribute("aria-pressed")).toBe("false");
  fireEvent.keyDown(pin, { key: "Enter" });
  expect(screen.getByTestId("broker-transfer-preset-all").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getAllByTestId("broker-transfer-pin")[0]!.getAttribute("aria-pressed")).toBe("true");
  for (const link of screen.getAllByTestId("broker-transfer-link")) {
    expect(link.getAttribute("aria-label")).toMatch(/에서 .+로 .+ 추정 이동/);
  }
});

const OTHER_SNAPSHOTS: readonly FeedBrokers[] = [
  { t: at("09:20:00"), sells: [entry("141", "삼성", 100)], buys: [entry("151", "키움", 50)] },
  { t: at("09:22:00"), sells: [entry("141", "삼성", 300)], buys: [entry("151", "키움", 100)] },
  { t: at("09:24:00"), sells: [entry("141", "삼성", 500)], buys: [entry("151", "키움", 150)] },
];
const OTHER_BARS: readonly Bar[] = OTHER_SNAPSHOTS.map((snap) => ({ t: snap.t, o: 71_000, h: 71_100, l: 70_900, c: 71_000, v: 500 }));

function renderWithOther() {
  return render(
    <TransferView
      snapshots={OTHER_SNAPSHOTS}
      gapBefore={OTHER_SNAPSHOTS.map(() => false)}
      gaps={[]}
      bars={OTHER_BARS}
      axis={{ from: at("09:20:00"), to: at("09:24:00") }}
    />,
  );
}

test("이동 보기의 제목은 공급·매도 증가와 흡수·매수 증가이고 이름 글자는 보통 굵기다", () => {
  const { container } = render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);

  const sankeyText = [...container.querySelectorAll("[data-testid=broker-transfer-sankey] text")];
  expect(sankeyText.map((text) => text.textContent)).toEqual(expect.arrayContaining(["공급 · 매도 증가", "흡수 · 매수 증가"]));
  const names = screen.getAllByTestId("broker-transfer-node").flatMap((node) => [...node.querySelectorAll("text")]);
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) expect(name.getAttribute("font-weight")).not.toBe("600");
});

test("기타(6위 아래)는 빗금·점선 없이 무채색 옅은 면 하나와 공급·흡수 비율 글 하나로 보인다", () => {
  const { container } = renderWithOther();

  expect(container.querySelector("[data-testid=broker-transfer-sankey] pattern")).toBeNull();
  const face = screen.getByTestId("broker-transfer-other-face");
  expect(face.textContent).toMatch(/^기타\(6위 아래\) 공급 \d+% · 흡수 \d+%$/);
  expect(container.querySelectorAll("[data-testid=broker-transfer-other-face]")).toHaveLength(1);

  const otherNodes = screen.getAllByTestId("broker-transfer-node").filter((node) => node.getAttribute("data-name") === OTHER_BROKER_LABEL);
  expect(otherNodes).toHaveLength(2);
  for (const node of otherNodes) {
    expect(node.querySelector("text")).toBeNull();
    const rect = node.querySelector("rect")!;
    expect(rect.getAttribute("fill")).toBe("var(--text-3)");
    expect(rect.getAttribute("stroke-dasharray")).toBeNull();
  }
  const otherLinks = screen
    .getAllByTestId("broker-transfer-link")
    .filter((link) => link.getAttribute("data-src") === OTHER_BROKER_LABEL || link.getAttribute("data-dst") === OTHER_BROKER_LABEL);
  expect(otherLinks.length).toBeGreaterThan(0);
  for (const link of otherLinks) {
    expect(link.getAttribute("fill")).toBe("var(--text-3)");
    expect(link.getAttribute("stroke-dasharray")).toBeNull();
    expect(link.getAttribute("stroke")).toBeNull();
  }
});

test("기타를 숨기면 기타 글이 사라진다", () => {
  renderWithOther();
  fireEvent.click(screen.getByTestId("broker-transfer-toggle-other"));
  expect(screen.queryByTestId("broker-transfer-other-face")).toBeNull();
});

test("시간 구간 선택 막대에는 흰 테두리가 없다", () => {
  render(<TransferView snapshots={SNAPSHOTS} gapBefore={GAP_BEFORE} gaps={[]} bars={BARS} axis={AXIS} />);
  const selection = screen.getByTestId("broker-transfer-brush").querySelector(".br-tr-brush-sel")!;
  expect(selection.getAttribute("stroke")).toBeNull();
});
